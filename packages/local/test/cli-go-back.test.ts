import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type About, aboutCopies, recordCopy } from "../src/before-upgrade.ts";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import { goBackHooks, goesBack, localGoBack } from "../src/cli/commands/local-go-back.ts";
import { copyKept, copyKeptOnce } from "../src/cli/kept-copy.ts";
import { RequestError } from "../src/client.ts";
import { addLanDevice, lanUser } from "../src/hub/lan/accounts.ts";
import { initializeHub } from "../src/hub/lan/control.ts";
import {
  commandsAfter,
  GoingBackError,
  goingBack,
  OLDER_DATA,
  type Plan,
} from "../src/hub/lan/go-back.ts";
import { type HandedOver, handingOver } from "../src/hub/lan/handed-over.ts";
import { leaveRecord, startLanHub } from "../src/hub/lan/start.ts";
import { runLocalProcess } from "../src/local/process.ts";
import { RELEASE_BEFORE } from "../src/version.ts";
import { Sandbox } from "./helpers.ts";
import { confirmJwk } from "./hub/confirm-jwk.ts";
import { older } from "./hub/older-hub.ts";

// `batolin local go-back` (4.13, decision 0066) as a person runs it, the hub's files real, its
// processes none. With the version before that restores it: test/e2e/goes-back.test.ts.

const SPARE = "S".repeat(43);

async function upgraded(t: TestContext) {
  const h = older(t);
  const on = (f: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(join(h.dir, "control.db"));
    try {
      f(db);
    } finally {
      db.close();
    }
  };
  on((db) => {
    addLanDevice(db, { id: SPARE, user: lanUser(db, "joseph") as string, name: "spare" });
  });
  const hub = await startLanHub(h.dir, { log: () => {}, keepIn: h.home });
  await hub.close();
  return { ...h, on };
}

/** The hand-over of the hub to `spare`, as its storage has it. */
function handOver(db: DatabaseSync, state: "moving" | "moved", now: number): void {
  const at = Math.floor(now / 1000);
  const content = Buffer.from(JSON.stringify({ epoch: 2, at })).toString("base64url");
  db.prepare(
    `INSERT OR REPLACE INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
       started_at, moved_content, moved_signature, exp) VALUES ('p', ?, 'u', ?, ?, ?, ?, 's', ?)`,
  ).run(SPARE, state, now, now, content, at + 7 * 86_400);
}

/** The command run on the data directory `home`; `answers`: what is typed, in a terminal. */
async function run(home: string, values: object = {}, answers?: string[], language = "en") {
  const said: string[] = [];
  const terminal = answers !== undefined;
  const stdin = Object.assign(new PassThrough(), { isTTY: terminal });
  const out = () => Object.assign(new PassThrough(), { isTTY: terminal, columns: 200 });
  const stderr = out();
  let asked = "";
  const left = [...(answers ?? [])];
  stderr.on("data", (d) => {
    asked += String(d);
    if (/\[y\/N\] $/.test(asked)) {
      const next = left.shift();
      asked += "\n";
      setImmediate(() => (next === undefined ? stdin.end() : stdin.write(`${next}\n`)));
    }
  });
  const ctx = {
    env: { BATOLIN_HOME: home, PATH: "/usr/bin:/bin", TERM: "xterm" },
    ...{ stdin, stdout: out(), stderr, json: false, signal: AbortSignal.timeout(15_000) },
    language: async () => language,
    inHostSession: async () => false,
    connect: async () => assert.fail("nothing is asked of a local process"),
    emit: (r: unknown, words: () => string) => said.push(words(), JSON.stringify(r)),
  } as unknown as CommandContext;
  const code = await localGoBack.run(ctx, { values: values as never, positionals: [] });
  const [text = "", json = "{}"] = said;
  return { code, text, json: JSON.parse(json) as Record<string, unknown>, asked };
}

/** A release, if there were one, after the last whose data this version changes. */
const READS = OLDER_DATA.replace(/\d+$/, (n) => String(Number(n) + 1));

describe("batolin local go-back (4.13, 0066)", () => {
  // Fails if a computer whose data is as the version before knows it is sent through all of this.
  it("no hub here: not needed, and nothing is done", async (t) => {
    const sb = new Sandbox(t);
    const r = await run(sb.home, { yes: true });
    assert.equal(r.code, EXIT.ok);
    assert.ok(
      r.text.startsWith(`This computer does not need this: install ${RELEASE_BEFORE} again`),
    );
    assert.equal(existsSync(join(sb.home, "before-upgrade")), false);
  });

  // Fails if a hub's computer is told that it is too late where the version before reads the data as
  // it is (#1254), or not told so where that version cannot.
  it("a hub here and no copy kept: not needed, where the version before reads its data", async (t) => {
    const h = await upgraded(t);
    rmSync(join(h.home, "before-upgrade"), { recursive: true });
    t.after(() => Object.assign(goBackHooks, { before: RELEASE_BEFORE }));
    Object.assign(goBackHooks, { before: READS });
    const file = join(h.dir, "hub.json");
    const hub = { ...JSON.parse(readFileSync(file, "utf8")), allow_idle_sleep: true };
    writeFileSync(file, JSON.stringify(hub), { mode: 0o600 });
    const r = await run(h.home, { yes: true });
    assert.deepEqual([r.code, r.json], [EXIT.ok, { state: "not_needed", from: READS }]);
    assert.match(r.text, new RegExp(`^This computer does not need this: install ${READS} again`));
    assert.match(
      r.text,
      new RegExp(
        `hub stop, then batolin hub start --allow-idle-sleep\\. It cannot go back to ${OLDER_DATA} or earlier: `,
      ),
    );
    Object.assign(goBackHooks, { before: OLDER_DATA });
    await assert.rejects(run(h.home, { yes: true }), /There is no data from before an upgrade/);
  });

  // Fails if "no", which Enter alone is, changes anything; or it goes on out of a terminal unasked.
  it("asked, and no by default: nothing changed", async (t) => {
    const h = await upgraded(t);
    const before = readdirSync(h.dir).length;
    const r = await run(h.home, {}, [""]);
    assert.equal(r.code, EXIT.ok);
    assert.match(
      r.asked,
      new RegExp(`This goes back to how it was before the upgrade from ${OLDER_DATA}\\.`),
    );
    assert.match(r.asked, /nothing changed/);
    assert.ok(readdirSync(h.dir).length >= before);
    assert.equal(goingBack(h.home), null);
    await assert.rejects(run(h.home), UsageError);
    assert.equal(existsSync(join(h.home, "after-upgrade")), false);
  });

  // Fails if the commands do not name who is to stay out, or this version goes on meanwhile: its
  // local process, or a new hub made where the one there was is only put aside.
  it("agreed: the commands to run, and this version does not start until it is undone", async (t) => {
    const h = await upgraded(t);
    h.on((db) => {
      db.prepare("UPDATE devices SET revoked_at = 'x' WHERE id = ?").run(SPARE);
    });
    const r = await run(h.home, {}, ["y"]);
    const commands = r.json["commands"] as string[];
    assert.deepEqual(commands.slice(0, 2), [
      `npm install --global @fluxvita/batolin@${OLDER_DATA}`,
      "batolin start",
    ]);
    const path = join(h.home, "before-upgrade", "hub-to-restore");
    assert.equal(commands[2], `batolin hub restore ${path} --revoke=${SPARE}`);
    for (const c of commands) assert.ok(r.text.includes(`\n  ${c}`), c);
    assert.match(r.asked, /computers you revoked: "spare"/);
    await assert.rejects(runLocalProcess(h.home), GoingBackError);
    const first = {
      ...{ port: 7443, admin: "joseph" },
      listen: { address: null, explicit: false, interface: null, network: null, gateway: null },
      device: { id: SPARE, name: "box", confirmKey: confirmJwk() },
    };
    assert.throws(() => initializeHub(h.home, first), GoingBackError);
    const again = await run(h.home, { yes: true });
    assert.deepEqual([again.json["state"], again.json["commands"]], ["under_way", commands]);
    const undone = await run(h.home, { undo: true });
    assert.equal(undone.json["state"], "undone");
    assert.equal(goingBack(h.home), null);
    assert.ok(existsSync(join(h.dir, "control.db")));
    await assert.rejects(run(h.home, { undo: true }), RequestError);
  });

  // Fails if --yes is taken for an answer to what nobody was told of: every computer has to join.
  it("another certificate since: asked by itself, --yes or not", async (t) => {
    const h = await upgraded(t);
    const { readHub, writeHubFile, initHub } = await import("../src/hub/lan/hub-data.ts");
    const { pemOf } = await import("../src/hub/lan/certificate.ts");
    const { writeFileSync } = await import("node:fs");
    const { file } = readHub(h.dir) as NonNullable<ReturnType<typeof readHub>>;
    const other = older(t);
    const made = initHub(other.home, {
      ...{ networkId: file.network_id, port: 0, listen: file.listen },
    });
    writeFileSync(join(h.dir, "cert.pem"), pemOf(made.der));
    writeFileSync(join(h.dir, "key.pem"), made.keyPem);
    writeHubFile(h.dir, { ...file, epoch: file.epoch + 1, certificate: made.file.certificate });
    await assert.rejects(run(h.home, { yes: true }), UsageError);
    const no = await run(h.home, { yes: true }, ["n"]);
    assert.match(no.asked, /all 1 have to join again\. Go back all the same\?/);
    assert.equal(goingBack(h.home), null);
    const r = await run(h.home, { yes: true }, ["y"]);
    assert.match(String((r.json["commands"] as string[])[2]), / --stale$/);
  });

  // Fails if the hub is put aside while it still runs: what it writes then would be lost.
  it("a hub that does not stop: nothing changed", async (t) => {
    const h = await upgraded(t);
    const { stopHubProcess } = goBackHooks;
    t.after(() => {
      goBackHooks.stopHubProcess = stopHubProcess;
    });
    goBackHooks.stopHubProcess = async () => ({ state: "timeout", pid: 4242, sure: true });
    await assert.rejects(run(h.home, { yes: true }), /could not be stopped \(pid 4242\)/);
    assert.equal(goingBack(h.home), null);
    assert.ok(existsSync(join(h.dir, "hub.json")));
  });

  // Fails if --undo with nothing to undo stops the hub all the same: every computer is cut off.
  it("--undo with nothing to undo: nothing is stopped", async (t) => {
    const h = await upgraded(t);
    const { stopHubProcess, stopLocalProcess } = goBackHooks;
    t.after(() => Object.assign(goBackHooks, { stopHubProcess, stopLocalProcess }));
    goBackHooks.stopHubProcess = async () => assert.fail("the hub is stopped");
    goBackHooks.stopLocalProcess = async () => assert.fail("the local process is stopped");
    await assert.rejects(run(h.home, { undo: true }), /nothing to undo/);
  });

  // Fails if one from a version that restores no hub is told that its present data is at fault, or
  // batolin start promises them a way back.
  it("from before 0.5.0: no way back, said as it is", async (t) => {
    const h = await upgraded(t);
    const about = aboutCopies(h.home).hub as About;
    recordCopy(h.home, "hub", { ...about, from: "0.4.2" });
    await assert.rejects(
      run(h.home, { yes: true }),
      /no going back to 0\.4\.2: that version has no/,
    );
    assert.equal(copyKept(h.home, "en"), null);
    assert.equal(copyKeptOnce(h.home, "en"), null);
    assert.ok(existsSync(join(h.copy, "control.db")), "the copy stays");
  });

  // Fails if whoever handed the hub over is sent through all of this for nothing (#1226), before the
  // hub's own end or after; if batolin start or doctor sends them there, a copy being there still; if
  // it is done in the middle of a hand-over; or if that a computer has yet to be told is not said.
  it("a hub handed over: said where it is, and nothing is done", async (t) => {
    const h = await upgraded(t);
    h.on((db) => handOver(db, "moving", Date.now()));
    await assert.rejects(run(h.home, { yes: true }), /being handed over to another/);
    assert.equal(copyKept(h.home, "en"), null);
    assert.equal(copyKeptOnce(h.home, "en"), null);
    h.on((db) => handOver(db, "moved", Date.now()));
    assert.equal(copyKept(h.home, "en"), null);
    t.after(() => Object.assign(goBackHooks, { before: RELEASE_BEFORE }));
    // The release before this one, whichever the copy was of; one that reads the data points on.
    Object.assign(goBackHooks, { before: READS });
    const reads = await run(h.home, { yes: true });
    assert.match(
      reads.text,
      new RegExp(`handed over to spare and goes on there.*batolin@${READS}$`, "m"),
    );
    assert.doesNotMatch(reads.text, /One thing stops/);
    Object.assign(goBackHooks, { before: OLDER_DATA });
    const pointing = await run(h.home, { yes: true });
    assert.equal(pointing.code, EXIT.ok);
    assert.equal(pointing.json["state"], "handed_over");
    assert.match(
      pointing.text,
      new RegExp(`handed over to spare and goes on there.*batolin@${OLDER_DATA}\n.*until `, "s"),
    );
    assert.match((await run(h.home, {}, [], "zh")).text, /移交给 spare.*\n.*旧中枢/s);
    const record = handingOver(h.dir) as HandedOver;
    leaveRecord(h.dir, record, () => assert.fail("nothing goes wrong"));
    const over = await run(h.home);
    assert.match(over.text, /handed over to spare/);
    assert.doesNotMatch(over.text, /One thing stops/);
    assert.equal(goingBack(h.home), null);
  });

  // Fails if the copy of a hub handed over is kept, with its key in it: once it starts again, the
  // form of its storage changed or not; or one is made of it.
  it("a hub handed over: no copy of it", async (t) => {
    const start = async (h: { dir: string; home: string }) =>
      (await startLanHub(h.dir, { log: () => {}, keepIn: h.home })).close();
    const h = await upgraded(t);
    h.on((db) => handOver(db, "moving", Date.now()));
    await start(h);
    assert.ok(existsSync(h.copy), "it may come to nothing");
    h.on((db) => handOver(db, "moved", Date.now()));
    await start(h);
    assert.equal(existsSync(h.copy), false);
    const before = older(t);
    const db = new DatabaseSync(join(before.dir, "control.db"));
    handOver(db, "moved", Date.now());
    db.close();
    await start(before);
    assert.equal(existsSync(before.copy), false);
  });

  // Fails if one that cannot be gone through with once all is stopped does not say that it is.
  it("not to be compared once stopped: said that all is stopped, nothing changed", async (t) => {
    const h = await upgraded(t);
    const { stopLocalProcess } = goBackHooks;
    t.after(() => {
      goBackHooks.stopLocalProcess = stopLocalProcess;
    });
    const spoilt = "nothing that is a database, though long enough to be one";
    goBackHooks.stopLocalProcess = async (home) => {
      writeFileSync(join(h.dir, "control.db"), spoilt);
      return stopLocalProcess(home);
    };
    await assert.rejects(
      run(h.home, { yes: true }),
      /stopped now: the hub's present data cannot be read\. Run batolin start/,
    );
    assert.equal(goingBack(h.home), null);
    assert.ok(existsSync(join(h.dir, "hub.json")));
  });

  // Fails if what does not apply is said, or what does is not, in either language.
  it("said: only what applies, each by name", () => {
    const none: Plan = {
      about: { from: "0.6.1", to: "0.7.0", at: "2026-12-30T10:00:00.000Z" },
      since: {
        ...{ revoke: [], removedUsers: [], lines: [], collaborators: [], closed: [] },
        ...{ keys: [], rules: [] },
        since: { accounts: [], devices: [] },
      },
      ...{ stale: false, devices: 2, restore: { path: "/a dir/it's", options: [] } },
    };
    assert.equal(goesBack(none, "en").length, 2);
    const all: Plan = {
      ...none,
      since: {
        ...{ revoke: [{ id: SPARE, name: "old" }], removedUsers: ["dan"], lines: ["docs"] },
        ...{ collaborators: [{ line: "team", account: "alice" }], closed: ["team"] },
        rules: ["notes"],
        ...{ keys: ["cora"], since: { accounts: ["bob"], devices: ["new"] } },
      },
    };
    for (const language of ["en", "zh"] as const) {
      const text = goesBack(all, language).join("\n");
      for (const name of ["old", "dan", "docs", "alice (team)", "notes", "cora", "bob", "new"]) {
        assert.ok(text.includes(name), `${language}: ${name}`);
      }
    }
    assert.equal(commandsAfter(none)[2], `batolin hub restore '/a dir/it'\\''s'`);
  });
});
