import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { RequestError } from "../../src/client.ts";
import { arrives, type Computer, computer, joinTo, rulesHere, until } from "./lan-network.ts";
import { freePort } from "./ports.ts";

// line.remove of a line on the hub, by its owner (4.14, 5.0; decision 0047): a real hub, two
// computers of one account. The hub's removal is confirmed first; then this computer's.

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof RequestError, String(err));
    return err.code;
  }
  return "done";
};

// Fails if this computer removes its half without the hub's: not confirmed, no proposal at all,
// or a confirmed one about something else (another line; other than a removal); if it does not
// once confirmed; if the other computer loses its seat with it; or if the proposal, used once,
// removes a line made again under the name.
it("only once the hub removed that very line; never one made again", {
  timeout: 240_000,
}, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const port = await freePort();
  const pass = (c: Computer) => ["--passphrase-file", c.passFile, "--timeout", "15"];
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
  };
  const hub = ["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "julian"];
  await run(box, [...hub, "--passphrase-file", box.passFile, "--same-user"]);
  assert.ok(await box.connected(30_000), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  for (const line of ["team", "side"]) {
    await run(box, ["line", "init", line]);
    await run(box, ["line", "share", line, ...pass(box)]);
  }
  await run(laptop, ["device", "lines", "add", "team", ...pass(laptop)]);
  await rulesHere(box);
  await rulesHere(laptop);
  const dev = await box.seat("team", "dev");
  await laptop.seat("team", "ops");
  assert.equal((await dev.send("ops", "hello"))["relayed"], true);
  await arrives(laptop, "ops", "hello");

  const lines = async (c: Computer) =>
    ((await c.request("line.list")) as { line: string }[]).map((l) => l.line).sort();
  const propose = async (line: string) =>
    (
      (await box.request("cloud.propose", { kind: "line.remove", params: { line } })) as {
        proposal_id: string;
      }
    ).proposal_id;
  const confirm = (id: string) => run(box, ["confirm", id, "--passphrase-file", box.passFile]);
  const remove = (line: string, proposal_id?: string) =>
    box.request("line.remove", { line, ...(proposal_id === undefined ? {} : { proposal_id }) });

  const team = await propose("team");
  const side = await propose("side");
  assert.equal(await refusal(remove("team")), "not_allowed", "no proposal");
  assert.equal(await refusal(remove("team", team)), "not_allowed", "not confirmed");
  await confirm(side);
  assert.equal(await refusal(remove("team", side)), "not_allowed", "another line's");
  assert.equal(await refusal(remove("team", "x".repeat(22))), "not_allowed", "nobody's");
  assert.ok((await lines(box)).includes("team"));
  assert.deepEqual(await box.queuedFor("team", "dev"), []);

  await confirm(team);
  const done = (await remove("team", team)) as Record<string, unknown>;
  assert.deepEqual([done["line"], done["seats"]], ["team", ["dev"]]);
  assert.ok(existsSync(join(done["moved_to"] as string, "rules.json")));
  assert.ok(!(await lines(box)).includes("team"));
  // Laptop's seat goes on, on a line of its own now.
  assert.ok(
    await until(async () => {
      const at = (await laptop.request("cloud.devices").catch(() => null)) as unknown;
      return at !== null && !JSON.stringify(at).includes('"team"');
    }),
    "nobody takes part in team",
  );
  assert.ok((await lines(laptop)).includes("team"));
  // What it had, beside batolin's word that the line was removed (which may be there already).
  assert.ok((await laptop.queuedFor("team", "ops")).includes("hello"));

  // The name again, for another line: the old proposal is good for nothing.
  await run(box, ["line", "init", "team"]);
  await run(box, ["line", "share", "team", ...pass(box)]);
  await rulesHere(box);
  await box.seat("team", "again");
  assert.equal(await refusal(remove("team", team)), "not_allowed", "used already");
  assert.ok((await lines(box)).includes("team"));
});

// Fails if `batolin line remove`, as its owner runs it, does not take the line from the hub and
// from this computer, with the list on standard error before; if laptop does not say which line
// ends there, where it was removed and until when, or line keep there does not end that; or if
// one this computer takes no part in is not removed on the hub alone.
it("batolin line remove, line keep, --on-hub: as a person runs them", {
  timeout: 240_000,
}, async (t) => {
  const box = await computer(t, "box");
  const laptop = await computer(t, "laptop");
  const port = await freePort();
  const pass = (c: Computer) => ["--passphrase-file", c.passFile];
  const run = async (c: Computer, args: string[]) => {
    const r = await c.cli(args);
    assert.equal(r.code, EXIT.ok, `${c.name} ${args.join(" ")}: ${r.stderr}`);
    return r;
  };
  const hub = ["hub", "start", "--listen", `127.0.0.1:${port}`, "--admin", "julian"];
  await run(box, [...hub, ...pass(box), "--same-user"]);
  assert.ok(await box.connected(30_000), `box: ${box.cloudState()}`);
  await joinTo(box, laptop, port, "laptop");
  for (const line of ["team", "side"]) {
    await run(box, ["line", "init", line]);
    await run(box, ["line", "share", line, ...pass(box), "--timeout", "15"]);
  }
  await run(laptop, ["device", "lines", "add", "team", ...pass(laptop), "--timeout", "15"]);
  await rulesHere(box);
  await rulesHere(laptop);
  await box.seat("team", "dev");
  await laptop.seat("team", "ops");

  // What would stop it on this computer stops it before the hub is asked: the line stays on both.
  const onHub = async () => JSON.stringify(await box.request("cloud.control", ASK)).includes("ops");
  const ASK = { operation: "line.contents", params: { line: "team" } };
  await run(box, ["line", "use", "team"]);
  const wrong = await box.cli([
    "line",
    "remove",
    "team",
    "--use",
    "defalut",
    "--yes",
    ...pass(box),
  ]);
  assert.notEqual(wrong.code, EXIT.ok);
  assert.match(wrong.stderr, /there is no line defalut/);
  assert.equal(await onHub(), true, "--use wrong: still on the hub");
  await run(box, ["line", "use", "default"]);
  const config = join(box.home, "config.json");
  const had = existsSync(config) ? readFileSync(config, "utf8") : null;
  writeFileSync(config, "{ broken", { mode: 0o600 });
  const broken = await box.cli(["line", "remove", "team", "--yes", ...pass(box)]);
  assert.notEqual(broken.code, EXIT.ok);
  assert.match(broken.stderr, /config\.json/);
  assert.equal(await onHub(), true, "config.json broken: still on the hub");
  if (had === null) rmSync(config);
  else writeFileSync(config, had, { mode: 0o600 });

  const gone = await run(box, ["line", "remove", "team", "--yes", ...pass(box), "--json"]);
  const reply = JSON.parse(gone.stdout.trim().split("\n").at(-1) as string);
  assert.deepEqual([reply.line, reply.seats, reply.current], ["team", ["dev"], null]);
  assert.match(gone.stderr, /your other computer[^\n]*\n {4}"laptop": seat ops\n/);
  assert.match(gone.stderr, /1 seat: dev \(/);
  assert.match(gone.stderr, /REMOVE line "team", for good/);
  assert.doesNotMatch((await run(box, ["line", "ls"])).stdout, /team/);

  // box's device goes by this machine's own name (its hub was started with none given).
  const its = box.cloudFile()?.device_name as string;
  const says = {
    test: (s: string) =>
      s.includes(`line team was removed on your computer “${its}”: `) &&
      s.includes("batolin line keep team"),
  };
  const status = async () => (await run(laptop, ["status", "team"])).stdout;
  assert.ok(await until(async () => says.test(await status()), 30_000), await status());
  assert.deepEqual(JSON.parse((await run(laptop, ["line", "keep", "team", "--json"])).stdout), {
    line: "team",
  });
  assert.equal(says.test(await status()), false);
  assert.match(await status(), /ops/);

  await run(box, ["device", "lines", "remove", "side"]);
  const both = await box.cli(["line", "remove", "nowhere", "--on-hub", "--yes", ...pass(box)]);
  assert.equal(both.code, EXIT.usage, both.stderr);
  const only = await run(box, ["line", "remove", "side", "--on-hub", "--yes", ...pass(box)]);
  assert.match(only.stdout, /line side is removed from the hub/);
  assert.match((await run(box, ["line", "ls"])).stdout, /side/, "this computer's own is there");
  const again = await box.cli(["line", "remove", "side", "--on-hub", "--yes", ...pass(box)]);
  assert.match(again.stderr, /no line side of yours on the hub/);
});
