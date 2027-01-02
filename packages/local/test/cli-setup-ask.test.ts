// `batolin setup ask` (4.13 "装好以后的一页"): what a session is told, and what the person is asked in a
// terminal of their own. The local process is a stand-in. Each test says what makes it fail.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { setupAsk, setupAskHooks } from "../src/cli/commands/setup-ask.ts";
import { setupPageOf } from "../src/cli/setup-page-text.ts";
import type { Client } from "../src/client.ts";
import type { SetupView } from "../src/local/setup-asks.ts";
import { assertNotRoot } from "./helpers.ts";

assertNotRoot();

const hooks = { ...setupAskHooks };
afterEach(() => Object.assign(setupAskHooks, hooks));

const VIEW: SetupView = {
  ...{ session: { name: "work", directory: "/w" }, state: "asked", until: 1_800_000_000_000 },
  ...{ line: "team", name: "helper", cwd: "/w", account: null, others: false, trusted: true },
  ...{ helper: "asked", allow: "there", passkey: null },
  shown: "h1",
};
const ONE = { request: "r1", session: "work", directory: "/w" };

/** Runs the command; `typed`: what the person types, null at its end for the input's end. */
async function run(
  kind: "operator" | "unclaimed" | "under a session",
  answer: (op: string, params: Record<string, unknown>, at: number) => unknown,
  o: { typed?: (string | null)[]; args?: object; json?: boolean; language?: "zh" } = {},
) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let now = 0;
  Object.assign(setupAskHooks, {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  });
  const text = { out: "", err: "" };
  const typed = [...(o.typed ?? [])];
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  const stream = (k: "out" | "err") => {
    const s = Object.assign(new PassThrough(), { isTTY: true });
    s.on("data", (d) => {
      text[k] += String(d);
      if (!/(y or n|y 或 n)[:：] ?$/.test(String(d))) return;
      const line = typed.shift();
      if (line === null || line === undefined) stdin.end();
      else stdin.write(`${line}\n`);
    });
    return s;
  };
  const client = {
    caller: { kind: kind === "unclaimed" ? "unclaimed" : "operator" },
    request: async (op: string, params: Record<string, unknown>) => {
      asked.push({ op, params });
      return answer(op, params, now);
    },
  } as unknown as Client;
  const ctx = {
    ...{ env: {}, json: o.json === true, signal: new AbortController().signal },
    ...{ stdin, stdout: stream("out"), stderr: stream("err") },
    language: async () => o.language ?? "en",
    connect: async () => client,
    inHostSession: async () => kind === "under a session",
    emit: (_: unknown, t: () => string) => {
      text.out += `${t()}\n`;
    },
  } as unknown as CommandContext;
  const given = { values: { ...o.args }, positionals: [] };
  const code = await setupAsk.run(ctx, given as unknown as Parameters<typeof setupAsk.run>[1]);
  return { code, ...text, asked, now };
}

describe("setup ask in a session", () => {
  const reply = (o: object) => ({
    ...{ line: "team", name: "helper", cwd: "/w", opened: true, helper: "asked", allow: "there" },
    ...o,
  });

  // Fails if a session gets to where the person answers: by its caller, or, where the local process
  // takes it for a person, by its process tree.
  it("asks and waits, and never answers", async () => {
    for (const kind of ["unclaimed", "under a session"] as const) {
      const r = await run(kind, (_op, _p, at) =>
        reply(at < 90_000 ? { state: "asked", page: true } : { state: "answered", helper: "done" }),
      );
      assert.equal(r.code, EXIT.ok);
      assert.deepEqual([...new Set(r.asked.map((a) => a.op))], ["setup.ask"]);
      assert.match(r.err, /Do not click for them/);
      assert.match(r.out, /batolin send helper - --line team$/m);
    }
  });

  // Fails if a session is told to send its person to a page that is not there, or kept waiting for it;
  // or told that they said no where nobody knows what they said.
  it("no browser; what was answered cannot be read", async () => {
    const closed = await run("unclaimed", () => reply({ state: "asked", opened: false }));
    assert.deepEqual([closed.code, closed.now], [EXIT.error, 0]);
    assert.match(closed.out, /no page open in your user's browser.*terminal/);
    assert.doesNotMatch(closed.out + closed.err, /A page is open/);
    // A terminal is no place to answer about the permission: nothing would be waiting there.
    const left = { state: "asked", helper: "there", allow: "asked", opened: false };
    const only = await run("unclaimed", () => reply(left));
    assert.match(only.out, /own terminal: batolin account allow-batolin\./);
    assert.doesNotMatch(only.out, /batolin setup ask/);
    const broken = await run("unclaimed", () => reply({ state: "nothing", helper: "unreadable" }));
    assert.match(broken.out, /cannot be read.*batolin doctor/);
    assert.doesNotMatch(broken.out, /want no helper/);
  });

  // Fails if it waits where nobody can see a page, or for ever; or a no is taken for a failure.
  it("nobody came, nobody answered, a no", async () => {
    const nobody = await run("unclaimed", () => reply({ state: "asked", page: false }));
    assert.deepEqual([nobody.code, nobody.now], [EXIT.error, 60_000]);
    assert.match(nobody.out, /in their own terminal, and answer there: batolin setup ask/);
    const silent = await run("unclaimed", () => reply({ state: "asked", page: true }));
    assert.deepEqual([silent.code, silent.now], [EXIT.error, 600_000]);
    const no = await run("unclaimed", () => reply({ state: "answered", helper: "declined" }));
    assert.equal(no.code, EXIT.ok);
    assert.match(no.out, /do not declare one yourself/);
  });
});

describe("setup ask in the person's terminal", () => {
  const local = (op: string, p: Record<string, unknown>) => {
    assert.equal(op, "setup.answer");
    if (p["request"] === undefined) return { requests: [ONE] };
    if (p["answer"] === undefined) return VIEW;
    return { ...VIEW, state: "answered", helper: p["answer"] === true ? "done" : "declined" };
  };
  const answers = (r: Awaited<ReturnType<typeof run>>) =>
    r.asked.flatMap((a) => ("answer" in a.params ? [a.params] : []));

  // Fails if Enter alone, or the input's end, is taken for a no: that is kept, and they would never be
  // asked again.
  it("only a letter is an answer", async () => {
    for (const typed of [[""], [null], ["maybe", ""]]) {
      const r = await run("operator", local, { typed });
      assert.deepEqual([r.code, answers(r)], [EXIT.error, []], JSON.stringify(typed));
      assert.match(r.out, /Not answered, and nothing was changed/);
    }
    for (const [typed, answer] of [
      ["y", true],
      ["n", false],
    ] as const) {
      const r = await run("operator", local, { typed: ["what", typed] });
      assert.equal(r.code, EXIT.ok);
      assert.deepEqual(answers(r), [{ request: "r1", answer, shown: "h1" }]);
    }
  });

  // Fails if the person in a terminal is told less than on the page.
  it("shown what the page shows", async () => {
    for (const language of ["en", "zh"] as const) {
      const r = await run("operator", local, {
        ...{ typed: [""] },
        ...(language === "zh" ? { language } : {}),
      });
      const page = setupPageOf(VIEW, language, true);
      for (const line of [
        page.title,
        ...page.first,
        ...page.items.flatMap((x) => x.items),
        ...page.after,
      ])
        assert.ok(r.out.includes(line), line);
    }
  });

  // Fails if it asks where nobody can type, or goes on with nothing to answer.
  it("nothing to answer; not in a terminal; what is the session's to give", async () => {
    const none = await run("operator", () => ({ requests: [] }));
    assert.equal(none.code, EXIT.error);
    assert.match(none.out, /btl seat add helper --host claude-code/);
    await assert.rejects(run("operator", local, { json: true }), UsageError);
    await assert.rejects(run("operator", local, { args: { name: "x" } }), UsageError);
  });
});

// Fails if what came of an answer, or that something changed, is not said, or not apart from the rest.
it("a note of its own", () => {
  const note = (o: Partial<SetupView>) => setupPageOf({ ...VIEW, ...o }, "en").note;
  assert.equal(note({}), null);
  assert.match(note({ failed: "helper" }) ?? "", /could not be set up, and nothing was changed/);
  const allow = note({ failed: "allow", registered: true }) ?? "";
  assert.match(allow, /^Your fingerprint is registered\. The permission could not be written/);
  assert.doesNotMatch(allow + note({ failed: "both" }), /nothing was changed/);
  assert.match(note({ changed: true }) ?? "", /Something changed while this page was open/);
});

// Fails if the page leaves out that others may wake the helper, or that it may not start, where that
// is so or is not known; or says it where it is not.
it("what is said only where it holds", () => {
  const items = (o: Partial<SetupView>) =>
    setupPageOf({ ...VIEW, ...o }, "en")
      .items.flatMap((x) => x.items)
      .join("\n");
  assert.doesNotMatch(items({}), /wake the helper|trusts that directory/);
  assert.match(items({ others: true }), /team has other people on it/);
  assert.match(items({ others: null }), /does not know yet whether team/);
  assert.match(items({ trusted: null }), /cannot tell whether Claude Code trusts/);
});
