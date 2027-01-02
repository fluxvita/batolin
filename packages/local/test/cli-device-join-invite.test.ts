// `batolin device join --invite` (4.13, 5.11 "一段话加入"): what a session is told, and what the person
// is asked in a terminal of their own. The local process is a stand-in (join-parts.test.ts has the
// real one). Each test says what makes it fail.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { deviceJoinCommand } from "../src/cli/commands/device-join.ts";
import { INVITE_WAIT_MS } from "../src/cli/commands/device-join-invite.ts";
import { type Client, RequestError } from "../src/client.ts";
import { type JoinView, LINE_WAIT_MS } from "../src/local/join-asks.ts";
import { ADMISSION_MS, writeInvite } from "../src/protocol/admission.ts";
import { assertNotRoot } from "./helpers.ts";

assertNotRoot();

const INVITE = writeInvite({
  id: Buffer.alloc(16, 1).toString("base64url"),
  origin: "https://192.168.1.5:7443",
  fingerprint: Buffer.alloc(32, 3).toString("base64url"),
  ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-" },
  open: { match: ["lin-desk"], to: "mick-desk", wake: true },
  expires: Date.now() + ADMISSION_MS / 2,
});
const VIEW: JoinView = {
  ...{ invite: INVITE, shown: "s1" },
  ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-", seats: ["lin-desk"], wake: true },
  session: { name: "work", directory: "/w", asks: null },
  ...{ hindrance: null, replaces: null, declined: false, ask: null, carries: false },
};
const CODE = "EV2F6-9YDAX";
const waits = (seat = true): JoinView => ({
  ...VIEW,
  ask: { state: "waiting", seat, asked: 1, until: 2, checkCode: CODE },
});

/** Runs the command: `answer` stands in for the local process, by the operation and its params. */
async function run(
  kind: "operator" | "unclaimed",
  answer: (op: string, params: Record<string, unknown>, at: number) => unknown,
  o: { picks?: (number | null)[]; sure?: boolean; args?: Record<string, unknown> } = {},
) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const offered: { labels: string[]; at: number }[] = [];
  let now = 0;
  let out = "";
  let err = "";
  const stderr = new PassThrough();
  stderr.on("data", (d) => {
    err += String(d);
  });
  const client = {
    caller: { kind },
    request: async (op: string, params: Record<string, unknown>) => {
      asked.push({ op, params });
      return answer(op, params, now);
    },
  } as unknown as Client;
  const ctx = {
    ...{ env: {}, json: false, signal: new AbortController().signal },
    ...{ stdin: new PassThrough(), stdout: new PassThrough(), stderr },
    language: async () => "en",
    connect: async () => client,
    emit: (_: unknown, text: () => string) => {
      out += `${text()}\n`;
    },
  } as unknown as CommandContext;
  const picks = [...(o.picks ?? [])];
  const command = deviceJoinCommand({
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    pick: async (labels, at) => {
      offered.push({ labels, at });
      return picks.shift() ?? null;
    },
    sure: async () => o.sure === true,
  });
  const code = await command.run(ctx, {
    values: { invite: INVITE, ...o.args },
    positionals: [],
  } as unknown as Parameters<typeof command.run>[1]);
  return { code, out, err, asked, offered, now };
}

describe("device join --invite in a session", () => {
  const reply = (o: object) => ({ name: "mick", line: "apps", expires: 1, seat: null, ...o });

  // Fails if the session answers for the person, or the check code gets to it.
  it("asks and waits, and never answers", async () => {
    const r = await run("unclaimed", (_op, _p, at) =>
      at < 60_000
        ? reply({ state: "asked", page: true })
        : at < 120_000
          ? reply({ state: "waiting", seat: true, checkCode: CODE })
          : reply({ state: "admitted", seat: true }),
    );
    assert.equal(r.code, EXIT.ok);
    assert.deepEqual([...new Set(r.asked.map((a) => a.op))], ["join.ask"]);
    assert.match(r.err, /Do not click for them/);
    assert.match(r.err, /Waiting to be let in/);
    assert.match(r.out, /take the seat with batolin join/);
    assert.doesNotMatch(r.out + r.err, new RegExp(CODE));
  });

  // Fails if the session is sent to take a seat before the line is here (#1219); if it is told that
  // it was not let in; or if it waits for ever, or is left with nothing that goes on.
  it("let in, the line not here yet: waited for, two minutes at most", async () => {
    const soon = await run("unclaimed", (_op, _p, at) =>
      reply({ state: "admitted", seat: true, place: at < 7000 ? "coming" : "here" }),
    );
    assert.equal(soon.code, EXIT.ok);
    assert.match(soon.out, /take the seat with batolin join/);
    assert.deepEqual([soon.asked.length, soon.err], [5, ""]);
    const long = await run("unclaimed", () =>
      reply({ state: "admitted", seat: true, place: "coming" }),
    );
    assert.equal(long.code, EXIT.timeout);
    assert.equal(long.now, LINE_WAIT_MS);
    assert.match(long.out, /^Let in to apps as mick.*Do not run batolin join now.*gives this/);
    assert.doesNotMatch(long.out, /Not let in/);
    const off = await run("unclaimed", () =>
      reply({ state: "admitted", seat: true, place: "off" }),
    );
    assert.deepEqual([off.code, off.asked.length], [EXIT.error, 1]);
    assert.match(off.out, /not on that line any more\. Do not take a seat/);
  });

  // Fails if it waits on for a page that nobody can see, or gives up on one somebody is reading.
  it("nobody at the page within a minute: their own terminal", async () => {
    const r = await run("unclaimed", () => reply({ state: "asked", page: false }));
    assert.equal(r.code, EXIT.timeout);
    assert.ok(r.now >= 60_000 && r.now < 70_000, String(r.now));
    assert.ok(r.out.includes(`batolin device join --invite ${INVITE}`));
    const read = await run("unclaimed", () => reply({ state: "asked", page: true }));
    assert.ok(read.now >= INVITE_WAIT_MS && read.now < INVITE_WAIT_MS + 10_000);
    assert.equal(read.code, EXIT.timeout);
  });

  // Fails if the page is asked for again without the person wanting it, or the session waits on.
  it("--show: the page once more, and no waiting", async () => {
    const waiting = { state: "waiting", seat: true };
    for (const [page, said, code] of [
      [true, /open in your user's browser/, EXIT.ok],
      [
        false,
        /not opened again: .*in their own terminal: batolin device join --invite/,
        EXIT.error,
      ],
    ] as const) {
      const r = await run("unclaimed", () => reply({ ...waiting, page }), { args: { show: true } });
      assert.match(r.out, said);
      assert.deepEqual(
        [r.code, r.asked],
        [code, [{ op: "join.ask", params: { invite: INVITE, show: true } }]],
      );
    }
    const plain = await run("unclaimed", () => reply({ state: "declined" }));
    assert.deepEqual(plain.asked[0]?.params, { invite: INVITE });
  });

  // Fails if it takes a seat the person did not give it, or asks again after a no.
  it("each end: what to do, and no more", async () => {
    for (const [o, said, code] of [
      [{ state: "admitted", seat: false }, /do not take a seat/, EXIT.ok],
      [{ state: "declined" }, /do not ask again/, EXIT.error],
      [{ state: "refused", reason: "not_them" }, /not_them/, EXIT.error],
      [{ state: "refused", reason: null }, /no reason given/, EXIT.error],
      [{ state: "expired" }, /has expired/, EXIT.error],
    ] as const) {
      const r = await run("unclaimed", () => reply(o));
      assert.match(r.out, said);
      assert.deepEqual([r.code, r.asked.length], [code, 1]);
    }
  });

  // Fails if the one form that a session may run lets it at the others.
  it("the invitation alone", async () => {
    for (const args of [{ lan: true }, { "passphrase-file": "/x" }, { name: "n" }]) {
      const got = run("unclaimed", () => reply({ state: "asked" }), { args });
      await assert.rejects(got, UsageError);
    }
    const bad = run("unclaimed", () => ({}), { args: { invite: "batolin-invite-1.secret" } });
    await assert.rejects(bad, (e: Error) => e instanceof UsageError && !/secret/.test(e.message));
  });
});

describe("device join --invite in the person's terminal", () => {
  // Fails if it does not stand at "do not join", or the check code is not shown.
  it("the three answers, standing at the last; then the check code", async () => {
    const r = await run("operator", (_op, p) => ("answer" in p ? waits() : VIEW), { picks: [0] });
    assert.equal(r.offered[0]?.at, 2);
    assert.equal(r.offered[0]?.labels[2], "Do not join");
    assert.deepEqual(r.asked.at(-1), {
      op: "join.answer",
      params: { invite: INVITE, answer: "session", shown: "s1" },
    });
    assert.ok(r.out.indexOf("batolin cannot check that") < r.out.indexOf(CODE));
    assert.doesNotMatch(r.out, /close this page/);
    assert.equal(r.code, EXIT.ok);
  });

  // Fails if leaving the question, or not ticking, is taken for a yes.
  it("no answer, or not sure: nothing is sent", async () => {
    const never = { ...VIEW, session: { name: "work", directory: "/w", asks: false } };
    for (const o of [{ picks: [null] }, { picks: [0], sure: false }]) {
      const r = await run("operator", () => never, o);
      assert.deepEqual(
        r.asked.map((a) => Object.keys(a.params)),
        [["invite"]],
      );
      assert.equal(r.code, EXIT.error);
    }
    const sure = await run("operator", (_op, p) => ("answer" in p ? waits() : never), {
      ...{ picks: [0], sure: true },
    });
    assert.equal(sure.asked.at(-1)?.params["sure"], true);
  });

  // Fails if an answer to what is there no more is taken, or the person is not told to look again.
  it("another session meanwhile: read again, and answered to that", async () => {
    let tries = 0;
    const r = await run(
      "operator",
      (_op, p) => {
        if (!("answer" in p)) return VIEW;
        return ++tries > 1 ? waits() : { ...VIEW, shown: "s2", changed: true };
      },
      { picks: [0, 0] },
    );
    assert.match(r.out, /Another session is asking now/);
    assert.equal(r.asked.at(-1)?.params["shown"], "s2");
  });

  // Fails if a session switching permission mode reports another session asking (#1211).
  it("permission mode changed meanwhile: says so and asks for confirmation again", async () => {
    let tries = 0;
    const skipping: JoinView = {
      ...VIEW,
      session: { name: "work", directory: "/w", asks: false },
      shown: "s2",
    };
    const r = await run(
      "operator",
      (_op, p) => {
        if (!("answer" in p)) return VIEW;
        return ++tries > 1 ? waits() : { ...skipping, changed: true, change: "mode" };
      },
      { picks: [0, 0], sure: true },
    );
    assert.match(r.out, /Whether this session asks before running commands has changed/);
    assert.doesNotMatch(r.out, /Another session is asking now/);
    assert.equal(r.asked.at(-1)?.params["shown"], "s2");
    assert.equal(r.asked.at(-1)?.params["sure"], true);
  });

  // Fails if a hub that cannot be reached ends it, or looks like a request that was made.
  it("not reached: said, and asked again", async () => {
    let tries = 0;
    const r = await run(
      "operator",
      (_op, p) => {
        if (!("answer" in p)) return VIEW;
        tries++;
        if (tries > 1) return waits();
        throw new RequestError({ code: "not_allowed", message: "x", reason: "no_hub" });
      },
      { picks: [1, 1] },
    );
    assert.match(r.out, /Not asked yet: lin's hub cannot be reached/);
    assert.equal(r.offered.length, 2);
    assert.equal(r.code, EXIT.ok);
  });

  // Fails if what the owner changed is agreed to by the earlier answer.
  it("changed: asked again, answered with yes or no", async () => {
    const now = {
      ...{ name: "mick", line: "infra", prefix: "mick-", devices: 1 },
      open: { match: ["lin-desk"], to: "mick-desk", wake: true },
    };
    const differs: JoinView = {
      ...VIEW,
      ask: {
        ...(waits().ask as NonNullable<JoinView["ask"]>),
        state: "differs",
        differs: ["line"],
        now,
      },
    };
    const r = await run("operator", (_op, p) => ("yes" in p ? waits() : differs), { picks: [1] });
    assert.match(r.out, /The line is now "infra"/);
    assert.equal(r.offered[0]?.at, 1);
    assert.deepEqual(r.asked.at(-1)?.params, { invite: INVITE, yes: false, shown: "s1" });
  });
});
