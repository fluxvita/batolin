import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { bindable, freePort } from "../hub/ports.ts";
import { type Answer, type Device, devices, PASS, type Ran } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { CHECK_CODE, cloud, PUT_IT, seat, seats } from "./steps.ts";

// batolin start --several (4.13 "几台电脑"), as a person takes two computers through it from
// nothing, every part a process of its own (devices.ts), on a local network made up for it
// (one-lan.ts): the hub's computer picks its own address and tells it, the other is given it by
// hand. Not here: finding the hub nearby (no mDNS in these tests).

const DOWN = "\x1b[B";
/** The first question, answered with its `n`th choice (0: not now). */
const several = (n: number): Answer => ({
  when: /Several computers used together\?\n[^◇]*enter choose\n.*\n$/,
  type: DOWN.repeat(n),
});
/** A passphrase asked; what is said beside the prompt may come after it. */
const pass = (what: string): Answer => ({
  when: new RegExp(`${what}[^\\n]*: (To confirm: [^\\n]*\\n)?$`),
  type: PASS,
});
const CONFIRM: Answer[] = [
  pass("Your batolin passphrase on this computer, to confirm it \\(Enter alone: not now\\)"),
];
const CURRENT: Answer = {
  when: /Make team your default line\?\n[^◇]*enter choose\n.*\n$/,
  type: "",
};
const LINES = /Which lines does this computer take part in\?\n[^◇]*team\n[^◇]*enter go on\n.*\n$/;

const hub = (box: Device) =>
  box.json<{ pid: number; listen: string[]; port: number }>(["hub", "status"]);

/** box and laptop with nothing yet, on one network; and the step on both, up to laptop's lines. */
async function two(t: TestContext) {
  const all = devices(t);
  const box = all.device("box");
  const laptop = all.device("laptop");
  const on = (await bindable("::1", 0)) ? "::1" : "127.0.0.2";
  const env = { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(await freePort("127.0.0.1", on)) };
  for (const d of [box, laptop]) d.also("./one-lan.ts", env);
  const step = (d: Device, answers: Answer[], onOutput?: (x: string) => Promise<void> | null) =>
    d.cli(["start", "--several"], {
      ms: 120_000,
      env: { NO_COLOR: "1", BATOLIN_LANG: "en" },
      answers,
      ...(onOutput === undefined ? {} : { onOutput }),
    });

  /**
   * Both taken through it: box waits while laptop joins, `choosing` once laptop is shown its
   * lines, `after` answered from then on. What laptop said.
   */
  const through = async (choosing: () => Promise<void>, after: Answer[]) => {
    let shown = "";
    let other: Promise<Ran> | null = null;
    const join = (address: string) =>
      step(laptop, [
        several(2),
        { when: /The hub's address\n[^◇]*$/, type: address },
        pass("New batolin passphrase for this computer"),
        pass("New batolin passphrase for this computer, again"),
        {
          when: /[\s\S]*account (\S+)\. Is it yours\?[^◇]*$/,
          type: (m) => {
            const code = CHECK_CODE.exec(m[0])?.[1];
            assert.deepEqual([code, m[1]], [shown, "lan:joseph"], "as box asked about");
            return "y";
          },
        },
        {
          when: LINES,
          type: async () => {
            await choosing();
            return " ";
          },
        },
        ...after,
      ]);
    const first = await step(
      box,
      [
        several(1),
        { when: /Go on\?[^◇]*$/, type: "y" },
        { when: /The administrator's account name: $/, type: "joseph" },
        pass("New batolin passphrase for this computer"),
        pass("New batolin passphrase for this computer, again"),
        { when: /Which line do your computers share\?\n[^◇]*● .*A new line…[^◇]*$/, type: "" },
        { when: /The new line's name\n[^◇]*$/, type: "" },
        // Its own hub: asked, and no passphrase.
        PUT_IT,
        CURRENT,
        {
          when: /Does that computer show (\S+) too, and whose is it\?[^◇]*$/,
          type: (m) => {
            shown = m[1] as string;
            return "m";
          },
        },
        pass("Your batolin passphrase on this computer, to confirm it"),
        {
          when: /Waiting for it to choose its lines[\s\S]*Enter: stop waiting; what is done stays\.\n$/,
          type: async () => {
            await other;
            return "";
          },
        },
      ],
      (x) => {
        const at = /batolin device join --lan (\S+), then/.exec(x)?.[1];
        if (at === undefined || !/Waiting for the other computer to join/.test(x)) return null;
        assert.equal(at, "192.168.77.1", "the address other computers reach it at");
        other = join(at);
        return other.then(() => {});
      },
    );
    assert.equal(first.code, 0, first.all);
    // start makes the hook entry before it looks for it.
    assert.doesNotMatch(first.all, /there is no hook entry/);
    const { listen, port } = await hub(box);
    assert.deepEqual(listen, [`127.0.0.1:${port}`, `192.168.77.1:${port}`]);
    return (await other) as unknown as Ran;
  };
  return { all, box, laptop, step, through };
}

describe("start --several, two computers from nothing", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the step does not take box through its hub, the line shared and the other computer
  // approved, or laptop through joining at the address box shows, the same check code on both,
  // and the line; if a message then does not go each way on the line made current; or if the
  // step, run again on both, asks for or does again anything that is done; or if a plain start on
  // a computer connected already still tells how several are used together (#547).
  it("set up on both, a message each way; run again, nothing is done twice", {
    timeout: 240_000,
  }, async (t) => {
    const { all, box, laptop, step, through } = await two(t);
    await all.step("both taken through it", async () => {
      const said = await through(async () => {}, [...CONFIRM, CURRENT]);
      assert.equal(said.code, 0, said.all);
      assert.deepEqual((await cloud(laptop)).lines, ["team"]);
    });

    await all.step("a message each way, on the current line", async () => {
      const dev = await seat(box, "dev");
      const ops = await seat(laptop, "ops");
      await all.wait("each shows the other's seat", async () =>
        (await seats(box)).has("ops") && (await seats(laptop)).has("dev") ? true : null,
      );
      for (const [from, as, to, name] of [
        [box, dev, laptop, "ops"],
        [laptop, ops, box, "dev"],
      ] as const) {
        await from.ok(["send", name, "-"], { ...as, input: `to ${name}` });
        // Without --line: team is the current line on both.
        await all.wait(`the message to ${name}`, async () => {
          const q = await to.json<{ message: { body: string } }[]>(["queue", name]);
          return q.some((e) => e.message.body === `to ${name}`) ? true : null;
        });
      }
    });

    await all.step("run again on both: gone on from where it was", async () => {
      const { pid } = await hub(box);
      const before = [await cloud(box), await cloud(laptop)].map((c) => c.lines);
      const again = await step(box, [
        {
          when: /Which line do your computers share\?\n[^◇]*● .*team.* \(on the hub already\)[^◇]*$/,
          type: "",
        },
        {
          when: /Waiting for the other computer to join\n[^◇]*Enter: stop waiting; what is done stays\.\n$/,
          type: "",
        },
      ]);
      assert.equal(again.code, 0, again.all);
      assert.equal((await hub(box)).pid, pid, "the same hub, running all along");
      const other = await step(laptop, []);
      assert.equal(other.code, 0, other.all);
      assert.deepEqual(
        [await cloud(box), await cloud(laptop)].map((c) => c.lines),
        before,
      );
    });

    await all.step("a plain start says nothing more of several computers", async () => {
      // Nor asks anything at all: nothing new was found (0049).
      const r = await laptop.cli(["start"], { ms: 120_000, answers: [] });
      assert.equal(r.code, 0, r.all);
      assert.match(r.all, /Next: in each session/);
      assert.doesNotMatch(r.all, /everal computers/);
    });
    all.done();
  });

  // Fails if laptop, its hub gone half way, does not keep what is done; or if the same command,
  // run as soon as the hub is back, does not go on from there: refused for a connection not back
  // yet, or asking again for what is done.
  it("the hub gone half way: laptop goes on with the same command, as soon as it is back", {
    timeout: 240_000,
  }, async (t) => {
    const { all, box, laptop, step, through } = await two(t);
    await all.step("the hub stops while laptop chooses its lines", async () => {
      const r = await through(async () => {
        await box.ok(["hub", "stop"]);
      }, []);
      assert.equal(r.code, 1, r.all);
      assert.deepEqual((await cloud(laptop)).lines, [], "joined, in no line yet");
    });
    await all.step("the hub back, the same command at once", async () => {
      await box.ok(["hub", "start"]);
      const r = await step(laptop, [{ when: LINES, type: " " }, ...CONFIRM, CURRENT]);
      assert.equal(r.code, 0, r.all);
      assert.deepEqual((await cloud(laptop)).lines, ["team"]);
    });
    all.done();
  });
});
