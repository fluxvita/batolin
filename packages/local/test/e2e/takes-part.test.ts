import assert from "node:assert/strict";
import { it } from "node:test";
import { devices } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { host } from "./host.ts";
import { HOST } from "./root.ts";

// "Take part in batolin", from nothing (4.2, 4.13 "加入", #1233): a computer where batolin is new,
// every part a process of its own, and in each session only what its guide and batolin's own
// answers tell it to run. BATOLIN_SHOW=1 prints what each of them reads.

interface Seat {
  seat: string;
  session_id: string | null;
  title?: string;
}

// Fails if a session that is told no more than to take part ends on another line than its user's
// others, or cannot say what it is for, give work to one it finds in status and have the answer; if
// one named like a seat is that seat here; or if one, closed and opened again, is its seat no more.
it("two sessions told to take part: work given, answered, and both again once reopened", {
  skip: NOT_AMONG_FEW,
  timeout: 180_000,
}, async (t) => {
  const all = devices(t);
  const box = all.device("box");
  // As a new data directory has it: nothing said of names.
  box.configure({ adapters: { [HOST]: { builtin: false, claim: undefined } } });
  await box.cli(["start", "--yes"]);
  const h = await host(t, box);
  const show = (who: string, argv: string[], text: string) => {
    if (process.env["BATOLIN_SHOW"] === "1")
      console.log(`\n[${who}] batolin ${argv.join(" ")}\n${text}`);
    return text;
  };
  const opened = async (id: string, name: string) => {
    const s = await h.open(id, name);
    return {
      ...s,
      run: async (argv: string[], input?: string) => show(id, argv, await s.ok(argv, input)),
    };
  };
  const held = (seat: string, id: string | null) =>
    all.wait(`${seat} held by ${id ?? "nobody"}`, async () => {
      const its = (await box.json<Seat[]>(["status"])).find((s) => s.seat === seat);
      return its !== undefined && its.session_id === id ? its : null;
    });

  const shop = await opened("s-shop", "default:review");
  await all.step("a name like a seat's makes none", async () => {
    await h.list();
    assert.deepEqual(await box.json(["status"]), []);
  });
  let docs = await opened("s-docs", "writing the docs");
  await all.step("both take part, by a name of their own", async () => {
    assert.match(await shop.run(["guide"]), /batolin join <name>/);
    const said = await shop.run(["join", "shop"]);
    assert.match(said, /seat shop on line default/);
    assert.match(said, /batolin seat describe --name/);
    await shop.run(["seat", "describe", "--name", "Shop page", "-"], "the shop page of the site");
    const taken = await docs.cli(["join", "shop"]);
    show("s-docs", ["join", "shop"], taken.all);
    assert.notEqual(taken.code, 0);
    assert.match(taken.all, /choose another name/);
    await docs.run(["join", "docs"]);
    assert.equal((await held("shop", "s-shop")).title, "Shop page");
    await held("docs", "s-docs");
  });

  const inQueue = async (seat: string) =>
    box.json<{ message: { id: string; body: string } }[]>(["queue", seat]);
  await all.step("work given to one that status shows, and answered", async () => {
    assert.match(await docs.run(["status"]), /shop .*\n[\s\S]*the shop page of the site/);
    await docs.run(["send", "shop", "-"], "Which prices are shown?");
    const [work] = (await inQueue("shop")).filter((m) => /prices/.test(m.message.body));
    assert.ok(work !== undefined);
    await shop.run(["reply", work.message.id], "With tax.");
    assert.ok((await inQueue("docs")).some((m) => m.message.body === "With tax."));
  });

  await all.step("closed, and opened again under another name: its seat", async () => {
    await docs.close();
    await held("docs", null);
    docs = await opened("s-docs", "something else");
    await held("docs", "s-docs");
    // Told to take part once more, it is what it was.
    assert.match(await docs.run(["join", "other"]), /seat docs on line default/);
  });
  show("a person", ["status"], await box.ok(["status"]).then((r) => r.all));
  show("a person", ["doctor"], (await box.cli(["doctor"])).all);
  all.done();
});
