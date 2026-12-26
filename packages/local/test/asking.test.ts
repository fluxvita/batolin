// The questions a command asks by itself (0049): which stream they are drawn on, what each word
// typed comes to, and the times on a proposal's page.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { yesNo } from "../src/cli/asking.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { askInTerminal } from "../src/cli/confirming.ts";

/** A terminal that has `typed` typed into it, and what each output got. */
function terminal(typed: string, o: { json?: boolean; tty?: boolean } = {}) {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
  const stdout = Object.assign(new PassThrough(), { isTTY: o.tty !== false, columns: 80 });
  const stderr = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
  const got = { out: "", err: "" };
  stdout.on("data", (d: Buffer) => {
    got.out += d.toString();
  });
  stderr.on("data", (d: Buffer) => {
    got.err += d.toString();
  });
  stdin.write(typed);
  const env = { NO_COLOR: "1", LANG: "en_US.UTF-8" };
  const signal = new AbortController().signal;
  const ctx = { env, stdin, stdout, stderr, signal, json: o.json === true };
  return { ctx: ctx as unknown as CommandContext, got };
}

// Fails if a question is drawn into the JSON, or into a file standard output goes to; or if what
// was answered does not stay on the screen.
test("drawn on the terminal's stream, never into the result", async () => {
  const plain = terminal("y\r");
  assert.equal(await yesNo(plain.ctx, "Go on?"), true);
  assert.match(plain.got.out, /◆ {2}Go on\?[\s\S]*○ Yes[\s\S]*● No[\s\S]*◇ {2}Go on\? {2}Yes\n\n$/);
  assert.match(plain.got.out, /↑↓ or y\/n move · enter choose/);
  assert.equal(plain.got.err, "");
  for (const o of [{ json: true }, { tty: false }]) {
    const x = terminal("y\r", o);
    assert.equal(await yesNo(x.ctx, "Go on?"), true);
    assert.equal(x.got.out, "", JSON.stringify(o));
    assert.match(x.got.err, /Go on\? {2}Yes/);
  }
});

// Fails if Enter alone is not the question's own default, or a word that is neither is a yes where
// yes is the default.
test("yes by default: Enter alone, but not another word", async () => {
  for (const [typed, want] of [
    ["\r", true],
    ["n\r", false],
    ["nope\r", false],
    ["what\r", false],
    ["what\x7f\x7f\x7f\x7f\r", true],
  ] as const) {
    assert.equal(await yesNo(terminal(typed).ctx, "Write it?", true), want, JSON.stringify(typed));
  }
});

// Fails if Ctrl-C at a question is taken for an answer: the command would go on to its next one.
test("Ctrl-C ends the command, as its signal does", async () => {
  await assert.rejects(yesNo(terminal("y\x03").ctx, "Write it?", true), { name: "AbortError" });
  await assert.rejects(askInTerminal(terminal("\x03").ctx, "Confirm it now?", "en"), {
    name: "AbortError",
  });
  const stop = new AbortController();
  const x = terminal("");
  const asked = yesNo({ ...x.ctx, signal: stop.signal }, "Write it?", true);
  setImmediate(() => stop.abort());
  await assert.rejects(asked, { name: "AbortError" });
});

// Fails if a proposal is confirmed or rejected by anything but its word, or by Enter alone.
test("confirm, reject, or not now", async () => {
  for (const [typed, want] of [
    ["y\r", "confirm"],
    ["r\r", "reject"],
    ["reject\r", "reject"],
    ["\r", "leave"],
    ["n\r", "leave"],
    ["ry\r", "leave"],
  ] as const) {
    assert.equal(await askInTerminal(terminal(typed).ctx, "Confirm it now?", "en"), want, typed);
  }
});

// Fails if a proposal's times are not the person's own clock's, or one of another day has no date.
test("a proposal's page: its times as the person's clock shows them", () => {
  const now = new Date();
  const at = (h: number, m: number, day = 0) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m).getTime() / 1000;
  const page = (created: number, exp: number) =>
    confirmPage(
      {
        ...{ proposal_id: "p1", kind: "device.rejoin", created, exp, params: {} },
        initiator: { user: "lan:julian", device_name: "box" },
      },
      "en",
    )[1];
  assert.equal(
    page(at(9, 5), at(9, 20)),
    "  proposed by lan:julian, asked for at 09:05, open until 09:20",
  );
  const next = new Date(at(0, 10, 1) * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const date = `${next.getFullYear()}-${two(next.getMonth() + 1)}-${two(next.getDate())}`;
  assert.match(
    page(at(23, 55), at(0, 10, 1)) ?? "",
    new RegExp(`23:55, open until ${date} 00:10$`),
  );
});
