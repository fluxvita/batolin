import assert from "node:assert/strict";
import { existsSync } from "node:fs";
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
