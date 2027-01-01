import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { pidsWithEnv } from "../helpers.ts";
import { freePort } from "../hub/ports.ts";
import { type Answer, type Device, type Devices, devices, PASS } from "./devices.ts";
import { NOT_AMONG_FEW } from "./few.ts";
import { type HostSession, host } from "./host.ts";
import { E2E_ROOT_ENV } from "./root.ts";
import { CONFIRMED, hubUp, localsUp, PASSPHRASE, seat } from "./steps.ts";

// A colleague let in with one text (5.11 "一段话加入", decision 0063), every part a process of its
// own (devices.ts): box is joseph's, the hub's computer; laptop is mick's, the agent there a session
// of a stand-in host (host.ts), and the page in the browser asked for as the browser asks for it.

const UP = "\x1b[A";
const LAN = "192.168.77.1";
const MINE = [{ when: PASSPHRASE, type: PASS }];
const NEW_PASS = [
  { when: /assphrase[^:\n]*: $/, type: PASS },
  { when: /again[^:\n]*: $/, type: PASS },
];
const COMPARE = /Have mick read you the check code[^◇]*$/;

/** What the browser would open: `open` and `plutil` of this device's own, which keep the file. */
function browser(d: Device): () => string | null {
  const bin = join(d.userHome, "bin");
  const kept = join(d.userHome, "opened.html");
  mkdirSync(bin, { recursive: true });
  const program = (name: string, text: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const handler = { LSHandlers: [{ LSHandlerURLScheme: "http", LSHandlerRoleAll: "a.browser" }] };
  program("plutil", `echo '${JSON.stringify(handler)}'`);
  program("open", `cp "$3" "${kept}"`);
  program("xdg-settings", "echo a-browser.desktop");
  program("gtk-launch", `cp "$2" "${kept}"`);
  return () =>
    existsSync(kept) ? (/url=(http[^"]+)"/.exec(readFileSync(kept, "utf8"))?.[1] ?? null) : null;
}

interface Page {
  title: string;
  first: string[];
  code: string | null;
  buttons: { label: string; answer?: string }[];
  shown: string;
  oneMore: boolean;
}
type Asked = { ok: boolean; page: Page; error?: { code: string; reason?: string } };

/** The page, as it runs in the browser: what it shows goes back with each answer. */
async function page(all: Devices, opened: () => string | null) {
  const url = new URL(await all.wait("a page opened", async () => opened()));
  const base = `${url.origin}${url.pathname}`;
  const post = async (name: string, value: object, headers: Record<string, string> = {}) =>
    (await (
      await fetch(`${base}${name}`, {
        ...{ method: "POST", body: JSON.stringify(value) },
        headers: { origin: url.origin, ...headers },
      })
    ).json()) as Record<string, unknown>;
  const { credential } = await post("session", { token: url.hash.slice("#token=".length) });
  const ask = async (value: object) =>
    (await post("api", value, { authorization: `Bearer ${credential}` })) as unknown as Asked;
  return {
    look: async () => (await ask({ op: "look" })).page,
    choose: async (label: RegExp) => {
      const { page: now } = await ask({ op: "look" });
      const button = now.buttons.find((b) => label.test(b.label));
      assert.ok(button !== undefined, JSON.stringify(now));
      const { label: _, ...answer } = button;
      return ask({ op: "answer", ...answer, shown: now.shown });
    },
  };
}

/** Its check code, after the words that say so. */
const codeOf = (p: Page) => p.code?.split(" ").at(-1) ?? "none";
const text = (p: Page) => JSON.stringify(p);

/** box the hub with team on it, joseph's seat dev there, and an invitation for mick. */
async function rig(t: TestContext, names: string[]) {
  const all = devices(t);
  const [box, ...rest] = ["box", ...names].map((n) => all.device(n)) as [Device, ...Device[]];
  const on = "::1";
  const port = await freePort(on);
  const net = { BL_E2E_LAN_ON: on, BL_E2E_LAN_PORT: String(port) };
  box.also("./one-lan.ts", net);
  for (const d of rest) d.also("./asks-often.ts", net);
  const opened = rest.map(browser);
  await localsUp(all, [box, ...rest]);
  await hubUp(all, box, port, LAN);
  await box.ok(["line", "init", "team"]);
  await box.ok(["line", "share", "team"], { answers: CONFIRMED });
  const dev = await seat(box, "dev");
  const { invite } = await box.json<{ invite: string }>([
    ...["invite", "new", "mick", "--line", "team", "--open", "dev"],
  ]);
  /** The session `id` on `d` asks, and its person says yes to it on the page. */
  const asks = async (n: number, id: string) => {
    const d = rest[n] as Device;
    const h = await host(t, d);
    const session = await h.open(id, "work");
    const command = session.cli(["device", "join", "--invite", invite]);
    const p = await page(all, opened[n] as () => string | null);
    const said = await p.choose(/this session/i);
    return { d, h, session, command, page: p, said };
  };
  /** The session's command killed, as when its turn is interrupted: by the invitation in it. */
  const interrupted = async (one: { command: Promise<unknown> }) => {
    const running = pidsWithEnv(E2E_ROOT_ENV, all.root).filter((pid) =>
      execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)]).includes(invite),
    );
    assert.equal(running.length, 1);
    for (const pid of running) process.kill(pid, "SIGKILL");
    await one.command;
  };
  /** What batolin says of what happened, before what a person's command prints. */
  const told = (d: Device, what: RegExp) =>
    all.wait(`${d.name} is told ${what}`, async () => {
      const { stderr } = await d.cli(["invite", "ls"], { answers: [] });
      return what.test(stderr) ? stderr : null;
    });
  const admit = (answers: Answer[]) => box.cli(["invite", "admit", "mick"], { answers });
  const letIn = async () => {
    const r = await admit([
      { when: COMPARE, type: UP },
      { when: PASSPHRASE, type: PASS },
    ]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.all, /mick is in\. Their mick-desk and dev can write to each other/);
  };
  const seated = (d: Device, id: string) =>
    all.wait(`${id} is mick-desk`, async () => {
      const s = await d.json<{ seat: string; session_id: string | null }[]>(["status", "team"]);
      return s.some((x) => x.seat === "mick-desk" && x.session_id === id) ? true : null;
    });
  /** dev and mick-desk write to each other, and each has it. */
  const talk = async (d: Device, session: HostSession) => {
    await all.wait("dev writes to mick-desk", async () => {
      const r = await box.cli(["send", "mick-desk", "-", "--line", "team"], {
        ...{ ...dev, input: "hello mick" },
      });
      return r.code === 0 ? true : null;
    });
    await session.ok(["send", "dev", "-"], "hello dev");
    for (const [on, at, body] of [
      [d, "mick-desk", "hello mick"],
      [box, "dev", "hello dev"],
    ] as const) {
      await all.wait(`${body} is there`, async () =>
        (await on.ok(["queue", at, "--line", "team", "--json"])).stdout.includes(body)
          ? true
          : null,
      );
    }
  };
  return { all, box, asks, interrupted, told, admit, letIn, seated, talk };
}

describe("let in with one text on a LAN hub", { skip: NOT_AMONG_FEW }, () => {
  // Fails if the check code reaches the session; somebody else with the same text takes mick's place;
  // letting in that was put off, or that failed, ends what they wait for or changes the code; or if
  // mick, let in, gets more than the one seat opened, or cannot confirm or leave by themselves.
  it("asked, read out, let in; the session that waits takes its seat", {
    timeout: 300_000,
  }, async (t) => {
    const r = await rig(t, ["laptop", "other"]);
    const { all, box } = r;
    const mick = await r.asks(0, "s-work");
    const code = codeOf(mick.said.page);
    assert.match(code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    // From the same address as the first: not taken in, and joseph is told.
    const other = await r.asks(1, "s-other");
    assert.deepEqual(other.said.error, { code: "not_allowed", reason: "full" });

    await all.step("not asked yet: they go on waiting", async () => {
      const left = await r.admit([{ when: COMPARE, type: "" }]);
      assert.equal(left.code, 0, left.all);
      assert.ok(left.all.includes(code), left.all);
      assert.match(left.all, /Not let in\. If you have not asked yet/);
      assert.equal(codeOf(await mick.page.look()), code);
    });
    await all.step("the rules changed meanwhile: not let in, the same code", async () => {
      const meanwhile = async () => {
        await box.ok(["rules", "pull", "team"]);
        const draft = join(box.home, "lines", "team", "rules.json");
        const rules = JSON.parse(readFileSync(draft, "utf8")) as { limits: object };
        const limits = { ...rules.limits, seat_hour: 31 };
        writeFileSync(draft, JSON.stringify({ ...rules, limits }));
        await box.ok(["rules", "push", "team"], { answers: MINE });
        return PASS;
      };
      const failed = await r.admit([
        { when: COMPARE, type: UP },
        { when: PASSPHRASE, type: meanwhile },
      ]);
      assert.notEqual(failed.code, 0, failed.all);
      assert.match(failed.all, /still waiting, with the same check code/);
      assert.equal(codeOf(await mick.page.look()), code);
    });
    // At once, as it is told: the line is here by then (#1219).
    const joins = mick.command.then(() => mick.session.cli(["join", "team:mick-desk"]));
    await all.step("let in", r.letIn);
    const told = await mick.command;
    assert.equal(told.code, 0, told.all);
    assert.match(told.all, /take the seat with batolin join/);
    const joined = await joins;
    assert.equal(joined.code, 0, joined.all);
    assert.ok(!told.all.includes(code), "the check code is not the session's");
    await r.interrupted(other);
    await r.seated(mick.d, "s-work");
    await all.step("both write to each other", () => r.talk(mick.d, mick.session));
    assert.match(text(await mick.page.look()), /There is nothing else for you to do/);

    await all.step("a name outside hers, and one not opened", async () => {
      const out = await mick.d.cli(["seat", "register", "team:qa"]);
      assert.match(out.stderr, /not_allowed/);
      const { env } = await seat(mick.d, "mick-qa");
      await mick.d.cli(["send", "dev", "-", "--line", "team"], { env, input: "from another" });
      await all.wait("mick-qa is told that it was refused", async () =>
        /was refused/.test(
          (await mick.d.ok(["queue", "mick-qa", "--line", "team", "--json"])).stdout,
        )
          ? true
          : null,
      );
      const there = await box.ok(["queue", "dev", "--line", "team", "--json"]);
      assert.ok(!there.stdout.includes("from another"));
    });
    await all.step("the first passphrase", async () => {
      const set = await mick.d.ok(["device", "passphrase"], { answers: NEW_PASS });
      assert.match(set.all, /Your passphrase is set/);
      await r.told(box, /mick set a batolin passphrase for the first time/);
    });
    await all.step("left, by themselves", async () => {
      const yes = [{ when: /Leave team\?[^◇]*$/, type: "y" }];
      await mick.d.ok(["line", "leave", "team"], { answers: yes });
      assert.deepEqual((await mick.d.json<{ lines: string[] }>(["device", "lines"])).lines, []);
      await r.told(box, /mick.*left/);
    });
    all.done();
  });

  // Fails if anybody has to come back for it: the session's command killed, the computer let in while
  // batolin was not running there.
  it("the command gone before that: the seat is given all the same", {
    timeout: 300_000,
  }, async (t) => {
    const r = await rig(t, ["laptop"]);
    const { all } = r;
    const mick = await r.asks(0, "s-work");
    await r.interrupted(mick);
    // Let in while that computer is off.
    await mick.d.ok(["local", "stop"]);
    await all.step("let in", r.letIn);
    await mick.d.ok(["line", "ls"]);
    await mick.h.attach();
    await r.seated(mick.d, "s-work");
    await r.told(mick.d, /now gets the messages on "team" for you.*Go back to it and tell it/);
    await all.step("both write to each other", () => r.talk(mick.d, mick.session));
    all.done();
  });
});
