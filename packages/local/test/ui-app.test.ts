import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { ui, uiHooks } from "../src/cli/commands/ui.ts";
import { AbortedError } from "../src/client.ts";
import { watchApp } from "../src/ui/app.ts";
import { Sandbox } from "./helpers.ts";

// How `batolin ui --app` learns that the app is gone (4.13 "桌面应用"). The walks, with processes, are
// e2e/ui-app.test.ts.

const soon = (ms = 60) => new Promise((r) => setTimeout(r, ms));

describe("the app watched", () => {
  // Fails if what the app writes ends it, or is waited on; or if the input ending, or failing, does
  // not end it.
  it("its input: over when that ends or fails, not by what is in it", async () => {
    for (const how of ["end", "destroy"] as const) {
      const input = new PassThrough({ highWaterMark: 16 });
      const app = watchApp(input, () => 7, 10);
      for (let i = 0; i < 8; i += 1) input.write("something the app says ".repeat(8));
      await soon();
      assert.equal(app.gone.aborted, false);
      assert.equal(input.readableLength, 0, "read, and let go");
      if (how === "end") input.end();
      else input.destroy(new Error("broken"));
      await soon();
      assert.equal(app.gone.aborted, true, how);
      app.stop();
    }
  });

  // Fails if another parent is not taken for the app's end, if one gone before the first look is
  // missed, or if it is looked at still once stopped.
  it("its process: over when the parent is another, or was gone at the start", async () => {
    let parent = 7;
    let looks = 0;
    const input = new PassThrough();
    const app = watchApp(
      input,
      () => {
        looks += 1;
        return parent;
      },
      10,
    );
    await soon();
    assert.equal(app.gone.aborted, false);
    parent = 1;
    await soon();
    assert.equal(app.gone.aborted, true);
    app.stop();
    const then = looks;
    await soon();
    assert.equal(looks, then);
    assert.equal(input.destroyed, true, "it keeps nothing running");
    const late = watchApp(new PassThrough(), () => 1, 10);
    assert.equal(late.gone.aborted, true);
    late.stop();
  });
});

describe("batolin ui --app, the local process still being started", () => {
  const { isPiped } = uiHooks;
  afterEach(() => {
    uiHooks.isPiped = isPiped;
  });

  // Fails if an app that goes meanwhile is waited out, or is told of as a failure; or if a failure
  // with the app there is not one.
  it("the app gone meanwhile: given up at once, no failure", async (t) => {
    const sb = new Sandbox(t);
    uiHooks.isPiped = () => true;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let asked = false;
    const ctx = (connect: CommandContext["connect"]) =>
      ({
        env: { BATOLIN_HOME: sb.home },
        ...{ stdin, stdout, stderr: new PassThrough(), json: false },
        signal: new AbortController().signal,
        connect,
      }) as unknown as CommandContext;
    // As Client.connect is: until it is there, or the signal it was given.
    const starting = ui.run(
      ctx(
        (o) =>
          new Promise((_, reject) => {
            asked = true;
            const { signal } = o ?? {};
            signal?.addEventListener("abort", () => {
              reject(new AbortedError("connect", signal.reason));
            });
          }),
      ),
      { values: { app: true }, positionals: [] },
    );
    await soon();
    assert.equal(asked, true);
    stdin.end();
    assert.equal(await starting, 0);
    assert.equal(stdout.readableLength, 0, "no address");

    const broken = ctx(async () => {
      throw new Error("it does not start");
    });
    const again = Object.assign(broken, { stdin: new PassThrough() });
    await assert.rejects(
      async () => ui.run(again, { values: { app: true }, positionals: [] }),
      /it does not start/,
    );
  });
});
