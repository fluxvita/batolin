// The target's half of a LAN hub's hand-over (5.11 "移交时交出状态", local/hub-accept.ts): the new
// hub's directory, the transfer written into it, the commit and its hub.moved checked, then the
// new hub at the new epoch (the administrator's identity moved to the target's account), started
// only then, and this device pointed at it. And each failure on the way: what stays, what goes.
// The old hub is the rig's, in this process; the target is maria's device `other`, its local
// process's connection to the old hub stood in by a HubPort over the rig's channel.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { before, describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { type CommandContext, EXIT, UsageError } from "../../src/cli/command.ts";
import { hubAccept, hubAcceptHooks } from "../../src/cli/commands/hub.ts";
import { HUB_LOOK_MS, HUB_WAIT_MS, hubWaitHooks } from "../../src/cli/hub-connection.ts";
import { COMMANDS, main } from "../../src/cli/main.ts";
import { type Client, LocalUnavailable, RequestError } from "../../src/client.ts";
import {
  certificateFingerprint,
  readCloudFile,
  writeCloudFile,
} from "../../src/cloud/cloud-file.ts";
import type { CloudHandler, Link, LinkParams } from "../../src/cloud/cloud-link.ts";
import type { StreamHandlers } from "../../src/cloud/streams.ts";
import { deviceKey } from "../../src/device-key.ts";
import { HOME_ENV, prepareHome } from "../../src/home.ts";
import { Notices, renumberNotices } from "../../src/hub/device/notices.ts";
import { readAcceptRecord, writeAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { makeCertificate } from "../../src/hub/lan/certificate.ts";
import { hubDir, hubStatus, runningHubAt } from "../../src/hub/lan/control.ts";
import { chunkBytes, TRANSFER_MS } from "../../src/hub/lan/handover.ts";
import { initHub, readHub, writeHubFile } from "../../src/hub/lan/hub-data.ts";
import { type MovedContent, signMoved } from "../../src/hub/lan/moved.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import {
  type AcceptOptions,
  acceptCheck,
  acceptHandover,
  type HubPort,
  hubAcceptHandlers,
  listenErrorNow,
  ownMoved,
} from "../../src/local/hub-accept.ts";
import { localParts } from "../../src/local/process.ts";
import { ProcessSnapshots } from "../../src/local/proctree.ts";
import { identity, inProcessWithStore, Sandbox, until } from "../helpers.ts";
import { type Channel, code, LOOPBACK_TOO, NETWORK, result, rig } from "./lan-rig.ts";
import { bindable, freePort } from "./ports.ts";

const LISTEN = {
  address: "127.0.0.1",
  explicit: true,
  interface: null,
  network: null,
  gateway: null,
};
/**
 * A port free here now (the new hub's, never listened on in these tests: spawn is a stand-in),
 * off the ephemeral range, so nothing running alongside is given it meanwhile (ports.ts).
 */
let PORT = 0;
before(async () => {
  PORT = await freePort("127.0.0.1");
});

function clock() {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms: number) => (offset += ms) };
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** A data directory for the target, its cloud.json pinning the rig's hub. */
function targetHome(t: TestContext, r: Rig): string {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-target-")));
  chmodSync(top, 0o700);
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  writeCloudFile(home, {
    origin: r.origin,
    device_id: r.members.other.device.id,
    device_name: "other",
    mode: "lan",
    certificate: r.hub.der.toString("base64url"),
    fingerprint: certificateFingerprint(r.hub.der),
    network_id: NETWORK,
    epoch: 1,
  });
  return home;
}

/** The hub's control channel as the local process's link gives it, over a rig channel. */
function portOver(
  ch: Channel,
  hooks: { beforeCommit?: () => void; loseCommitReply?: boolean; breakAfter?: number } = {},
): HubPort & { replies: Record<string, unknown>[] } {
  const replies: Record<string, unknown>[] = [];
  return {
    replies,
    request: async (op, params) => {
      if (op === "hub.transfer.commit") hooks.beforeCommit?.();
      const reply = await ch.ask(op, params);
      replies.push(reply);
      if (op === "hub.transfer.commit" && hooks.loseCommitReply === true) {
        throw new ProtocolError("offline", "the connection went", { sent: true });
      }
      return reply;
    },
    openStream: async (op, params, handlers: StreamHandlers) => {
      const reply = await ch.ask(op, params);
      if (reply["ok"] !== true) {
        const e = reply["error"] as { code: string; message: string };
        throw new ProtocolError(e.code as never, e.message);
      }
      const id = reply["id"];
      let seen = 0;
      let given = 0;
      const timer = setInterval(() => {
        const mine = ch.unasked.filter((f) => f["stream"] === id);
        for (; seen < mine.length; seen++) {
          if (hooks.breakAfter !== undefined && given >= hooks.breakAfter) {
            clearInterval(timer);
            handlers.onEnd("offline");
            return;
          }
          given++;
          handlers.onEvent(mine[seen] as Record<string, unknown>);
          if ((mine[seen] as Record<string, unknown>)["done"] === true) clearInterval(timer);
        }
      }, 5);
      return { close: () => clearInterval(timer) };
    },
  };
}

/** A hand-over to maria's `other` confirmed by both accounts; its id and her channel. */
async function moving(r: Rig) {
  const admin = await r.connect(r.members.admin);
  const maria = await r.connect(r.members.other);
  const id = result(
    await r.submit(admin, r.members.admin, "hub.handover", { device: r.members.other.device.id }),
  )["proposal_id"] as string;
  assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
  assert.deepEqual(result(await r.decide(maria, r.members.other, id)), { state: "confirmed" });
  return { id, maria };
}

describe("hub accept: the target's half (5.11)", () => {
  // Fails if the new hub is not made from the transfer (every device, the network kept), is
  // started before the old hub's hub.moved is checked, does not take the new epoch, does not
  // move the administrator's identity to the target's account (maria's, not joseph's), or this
  // device is not pointed at it through 127.0.0.1 with its certificate and epoch.
  it("transferred, committed, then started; maria administers; 127.0.0.1", async (t) => {
    // ::1 stands in for the LAN address where there is one: its address then differs from the
    // 127.0.0.1 this device reaches its own hub at.
    const listen = (await bindable("::1", PORT)) ? { ...LISTEN, address: "::1" } : LISTEN;
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    const starts: string[] = [];
    const out = await acceptHandover(
      {
        home,
        addressCheck: LOOPBACK_TOO,
        hub: portOver(m.maria),
        spawn: async () => {
          // Started only once the hub.moved is checked and recorded.
          starts.push(readAcceptRecord(dir)?.stage ?? "none");
          return { ok: true, pid: 4242 };
        },
      },
      m.id,
      listen,
      PORT,
    );
    assert.deepEqual(starts, ["committed"]);
    const host = listen.address === "::1" ? "[::1]" : "127.0.0.1";
    assert.deepEqual([out.address, out.epoch, out.pid], [`https://${host}:${PORT}`, 2, 4242]);
    assert.equal(readAcceptRecord(dir)?.stage, "started");
    const hub = readHub(dir);
    assert.equal(hub?.file.epoch, 2);
    assert.equal(hub?.file.network_id, NETWORK);
    assert.equal(out.fingerprint, hub?.file.certificate.fingerprint);
    const fresh = openLanStores(dir);
    const old = r.reopen();
    try {
      const count = (db: typeof old) =>
        (db.prepare("SELECT count(*) AS n FROM devices").get() as { n: number }).n;
      assert.equal(count(fresh.control), count(old));
      const admin = fresh.control
        .prepare("SELECT value FROM meta WHERE key = 'lan_admin'")
        .get() as {
        value: string;
      };
      const maria = old
        .prepare("SELECT user FROM devices WHERE id = ?")
        .get(r.members.other.device.id) as { user: string };
      assert.equal(admin.value, maria.user, "the administrator's identity goes to maria");
    } finally {
      fresh.relay.close();
      fresh.control.close();
    }
    const cloud = readCloudFile(home);
    assert.ok(cloud.kind === "present");
    assert.deepEqual(
      [cloud.file.origin, cloud.file.fingerprint, cloud.file.epoch],
      [`https://127.0.0.1:${PORT}`, out.fingerprint, 2],
    );
  });

  // Fails if the prefix a device holds for a wildcard seat does not go with the hub: until that
  // device connects again, another could take it, and a message to a name under it finds nobody; or if a restored hub's notices_id
  // (5.10) stays behind: restored devices would take the next restore's for the one they know.
  it("the prefixes held and the notices' numbering go with the hub, whoever is off meanwhile", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const holder = r.members.admin.device.id;
    const old = r.reopen();
    const { user } = old.prepare("SELECT user FROM devices WHERE id = ?").get(holder) as {
      user: string;
    };
    old
      .prepare("INSERT INTO lines (name, owner, version, created) VALUES ('team', ?, 1, 'x')")
      .run(user);
    old
      .prepare(
        "INSERT INTO name_holds (line, prefix, device, max_names, held_at) VALUES ('team', 'job-', ?, 5, 'x')",
      )
      .run(holder);
    renumberNotices(old);
    const numbering = new Notices(old).numbering();
    const m = await moving(r);
    const home = targetHome(t, r);
    await acceptHandover(
      {
        home,
        addressCheck: LOOPBACK_TOO,
        hub: portOver(m.maria),
        spawn: async () => ({ ok: true, pid: 4242 }),
      },
      m.id,
      LISTEN,
      PORT,
    );
    const fresh = openLanStores(hubDir(home));
    try {
      assert.equal(new Notices(fresh.control).numbering(), numbering);
      const held = fresh.control.prepare("SELECT * FROM name_holds").all();
      assert.deepEqual(
        held.map((h) => ({ ...h })),
        [{ line: "team", prefix: "job-", device: holder, max_names: 5, held_at: "x" }],
      );
    } finally {
      fresh.relay.close();
      fresh.control.close();
    }
  });

  // Fails if a hub whose hand-over is not committed yet can be started (it would listen with no
  // hub.moved for it).
  it("not committed: the new hub does not start", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    // Broken after the first chunk: the transfer fails, what was made goes.
    await assert.rejects(
      acceptHandover(
        { home, addressCheck: LOOPBACK_TOO, hub: portOver(m.maria, { breakAfter: 1 }) },
        m.id,
        LISTEN,
        PORT,
      ),
      /ended before it was done/,
    );
    for (const f of ["hub.json", "handover.json", "control.db"]) {
      assert.equal(existsSync(join(dir, f)), false, f);
    }
    // A hub left mid-way (initialized): refused.
    prepareHome(dir, undefined, { socket: false });
    const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: LISTEN });
    writeRecord(dir, {
      proposal_id: m.id,
      stage: "initialized",
      fingerprint: hub.file.certificate.fingerprint,
    });
    await assert.rejects(startLanHub(dir, { log: () => {} }), /not committed yet/);
  });

  // Fails if a commit refused because the old hub unfroze (transfer_failed) leaves the new hub's
  // files behind: the network is the old hub's still.
  it("transfer_failed: what was made goes", async (t) => {
    const k = clock();
    const r = await rig(t, { now: k.now, sweepMs: 3_600_000, addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    await assert.rejects(
      acceptHandover(
        {
          home,
          addressCheck: LOOPBACK_TOO,
          hub: portOver(m.maria, { beforeCommit: () => k.advance(TRANSFER_MS) }),
        },
        m.id,
        LISTEN,
        PORT,
      ),
      (e: unknown) => e instanceof ProtocolError && e.code === "transfer_failed",
    );
    for (const f of ["hub.json", "handover.json", "control.db", "key.pem"]) {
      assert.equal(existsSync(join(hubDir(home), f)), false, f);
    }
  });

  // Fails if a commit whose answer is lost leaves anything but `committing` (the transfer kept),
  // or the hub.moved the old hub pushes (followMoved) is not taken as its answer: recorded,
  // checked, then the next hub accept finishes with it, this device at 127.0.0.1.
  it("the commit's answer lost: committing; the pushed hub.moved finishes it", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    const port = portOver(m.maria, { loseCommitReply: true });
    await assert.rejects(
      acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: port }, m.id, LISTEN, PORT),
      /went/,
    );
    assert.equal(readAcceptRecord(dir)?.stage, "committing");
    assert.ok(existsSync(join(dir, "control.db")), "the transfer kept");
    const lost = result(port.replies.at(-1) as Record<string, unknown>)["moved"] as {
      content: string;
      signature: string;
    };
    const content = JSON.parse(Buffer.from(lost.content, "base64url").toString()) as MovedContent;
    // Not ours (another fingerprint): not taken.
    assert.equal(
      ownMoved(home, lost, { ...content, fingerprint: "x".repeat(43) }, LOOPBACK_TOO),
      null,
    );
    assert.equal(ownMoved(home, lost, content, LOOPBACK_TOO), `https://127.0.0.1:${PORT}`);
    assert.equal(readAcceptRecord(dir)?.stage, "committed");
    const out = await acceptHandover(
      { home, addressCheck: LOOPBACK_TOO, hub: port, spawn: async () => ({ ok: true, pid: 7 }) },
      m.id,
      LISTEN,
      PORT,
    );
    assert.equal(out.epoch, 2);
    assert.equal(readAcceptRecord(dir)?.stage, "started");
  });

  // Fails if a machine that is a hub already, or one with another hand-over under way, takes
  // this one; or a hand-over is begun with no address other devices reach, or port 0.
  it("refused: a hub already, another hand-over, no address, port 0", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const port = portOver(m.maria);
    await assert.rejects(
      acceptHandover(
        { home, addressCheck: LOOPBACK_TOO, hub: port },
        m.id,
        { ...LISTEN, address: null },
        PORT,
      ),
      /needs an address/,
    );
    await assert.rejects(
      acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: port }, m.id, LISTEN, 0),
      /not 0/,
    );
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    initHub(dir, { networkId: NETWORK, port: 0, listen: LISTEN });
    await assert.rejects(
      acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: port }, m.id, LISTEN, PORT),
      /a hub already/,
    );
    writeRecord(dir, { proposal_id: "o".repeat(22), stage: "initialized", fingerprint: "f" });
    await assert.rejects(
      acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: port }, m.id, LISTEN, PORT),
      /under way/,
    );
  });
});

/** A handover.json as the target writes it (the fields a test needs). */
function writeRecord(
  dir: string,
  o: { proposal_id: string; stage: string; fingerprint: string },
): void {
  writeFileSync(
    join(dir, "handover.json"),
    JSON.stringify({
      v: 1,
      ...o,
      address: `https://127.0.0.1:${PORT}`,
      port: PORT,
      old_certificate: "x",
      old_epoch: 1,
    }),
    { mode: 0o600 },
  );
}

describe("the new hub's port, found taken in time", () => {
  // Fails if a port taken is found only after the state is handed over (the new hub then cannot
  // listen where hub.moved says): the back half stops before hub.transfer, leaves nothing, and the
  // proposal's one transfer is still to be opened.
  it("before the transfer: stopped, nothing left, the transfer still to open", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const taken = createServer();
    await new Promise<void>((res) => taken.listen(PORT, "127.0.0.1", () => res()));
    t.after(() => taken.close());
    await assert.rejects(
      acceptHandover(
        { home, addressCheck: LOOPBACK_TOO, hub: portOver(m.maria) },
        m.id,
        LISTEN,
        PORT,
      ),
      /cannot be listened on/,
    );
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
    await new Promise<void>((res) => taken.close(() => res()));
    const out = await acceptHandover(
      {
        home,
        addressCheck: LOOPBACK_TOO,
        hub: portOver(m.maria),
        spawn: async () => ({ ok: true, pid: 9 }),
      },
      m.id,
      LISTEN,
      PORT,
    );
    assert.equal(out.epoch, 2, "the transfer was still to be opened");
  });

  // Fails if hub accept on the command line confirms the hand-over (freezing the old hub) before
  // finding the port taken: it says so first, a usage error, nothing confirmed or asked.
  it("hub accept: a port taken is said before anything is confirmed", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const home = targetHome(t, r);
    // ::1 stands in for a LAN address (127.0.0.1 alone is refused: no other device reaches it).
    const taken = createServer();
    const bound = await new Promise<boolean>((res) => {
      taken.once("error", () => res(false));
      taken.listen(PORT, "::1", () => res(true));
    });
    if (!bound) return t.skip("no ::1 here");
    t.after(() => taken.close());
    const err: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const code = await main(
      ["hub", "accept", "--same-user", "--listen", `[::1]:${PORT}`],
      {
        env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
        stdin: Readable.from([]),
        stdout: new PassThrough(),
        stderr,
        inHostSession: async () => false,
      },
      COMMANDS,
    );
    assert.equal(code, EXIT.usage, err.join(""));
    assert.match(err.join(""), /cannot be listened on/);
  });
});

describe("a hub.moved not for this hand-over", () => {
  // Fails if the commit's answer is taken when it is a hub.moved the old hub signed but for
  // another new hub (another address here): the new hub is then not started, nothing followed.
  it("signed by the old hub, but another address: refused", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const port = portOver(m.maria);
    const keyPem = readFileSync(join(r.dir, "key.pem"), "utf8");
    const real = port.request;
    port.request = async (op, params) => {
      const reply = await real(op, params);
      if (op !== "hub.transfer.commit" || reply["ok"] !== true) return reply;
      const moved = result(reply)["moved"] as { content: string };
      const c = JSON.parse(Buffer.from(moved.content, "base64url").toString()) as MovedContent;
      return {
        ...reply,
        result: { moved: signMoved(keyPem, { ...c, address: "https://192.0.2.99:7443" }) },
      };
    };
    let started = false;
    await assert.rejects(
      acceptHandover(
        {
          home,
          addressCheck: LOOPBACK_TOO,
          hub: port,
          spawn: async () => {
            started = true;
            return { ok: true, pid: 1 };
          },
        },
        m.id,
        LISTEN,
        PORT,
      ),
      /not for this new hub/,
    );
    assert.equal(started, false);
    assert.notEqual(readAcceptRecord(hubDir(home))?.stage, "committed");
  });
});

describe("hub accept and the same user (5.11)", () => {
  // Fails if hub accept goes on, off a terminal and without --same-user, when it cannot tell that
  // this user's local process has no host account attached (here: no local process to ask):
  // a usage error naming --same-user, before anything is confirmed, nothing started.
  it("without --same-user, off a terminal: a usage error, nothing done", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const home = targetHome(t, r);
    const err: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const code = await main(
      ["hub", "accept", "--listen", `[::1]:${PORT}`],
      {
        env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
        stdin: Readable.from([]),
        stdout: new PassThrough(),
        stderr,
        inHostSession: async () => false,
      },
      COMMANDS,
    );
    assert.equal(code, EXIT.usage, err.join(""));
    assert.match(err.join(""), /--same-user/);
    assert.equal(existsSync(join(home, "batolin.sock")), false, "no local process started");
  });
});

describe("hub accept's same-user check, before it connects", () => {
  // Fails if hub accept, without --same-user and unable to tell whether a host account is
  // attached (no local process answers), does anything past the check: a connection that may
  // start the local process, a request (the confirmation, hub.accept). Run on a context made
  // here, whose connection starts nothing.
  it("refused before any connection that could start the local process", async (t) => {
    // Any address found free (192.0.2.7, a documentation address): what is tested is what comes
    // before the connection, on any machine.
    hubAcceptHooks.probe = async () => null;
    t.after(() => {
      hubAcceptHooks.probe = listenErrorNow;
    });
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const home = targetHome(t, r);
    const connects: unknown[] = [];
    const requests: unknown[] = [];
    const client = {
      request: async (op: string) => {
        requests.push(op);
        return {};
      },
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { [HOME_ENV]: home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
      inHostSession: async () => false,
      language: async () => "en",
      connect: async (o?: { autospawn?: boolean }) => {
        connects.push(o ?? {});
        // Asking whether a host account is attached: nothing runs, nothing is started.
        if (o?.autospawn === false) throw new LocalUnavailable("not running");
        return client;
      },
      emit: () => {},
      readStdin: async () => "",
    } as unknown as CommandContext;
    await assert.rejects(
      hubAccept.run(ctx, {
        values: { listen: `192.0.2.7:${PORT}` } as never,
        positionals: [],
      }),
      (e: unknown) => e instanceof UsageError && /--same-user/.test(e.message),
    );
    assert.deepEqual(
      connects,
      [{ autospawn: false }],
      "only asked, never a connection that starts it",
    );
    assert.deepEqual(requests, []);
  });
});

describe("loopback, refused unless given in-process", () => {
  // Fails if a hub, a target or a hub.accept made as hub/main.ts and the local process make them
  // (no address check given) takes a loopback address for a new hub: no other device reaches
  // it. Only the tests' in-process construction passes LOOPBACK_TOO.
  it("the old hub's hub.transfer, by default: bad_request", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const target = await import("../../src/hub/lan/certificate.ts");
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const der = target.certify("new", privateKey, publicKey).der;
    const reply = await m.maria.ask("hub.transfer", {
      proposal_id: m.id,
      address: `https://127.0.0.1:${PORT}`,
      fingerprint: target.fingerprintOf(der),
      certificate: der.toString("base64url"),
    });
    assert.equal(code(reply), "bad_request");
    assert.match(JSON.stringify(reply), /not one other devices reach/);
  });

  it("the target, by default: the old hub's hub.moved to loopback does not check", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    let started = false;
    await assert.rejects(
      acceptHandover(
        {
          home,
          hub: portOver(m.maria),
          spawn: async () => {
            started = true;
            return { ok: true, pid: 1 };
          },
        },
        m.id,
        LISTEN,
        PORT,
      ),
      /not one other devices reach/,
    );
    assert.equal(started, false);
  });

  it("hub.accept, by default: listen on loopback refused before anything", async () => {
    const asked: string[] = [];
    const [[, handler]] = hubAcceptHandlers({
      home: "/nonexistent",
      hub: {
        request: async (op) => {
          asked.push(op);
          return {};
        },
        openStream: async (op) => {
          asked.push(op);
          return { close: () => {} };
        },
      },
    }) as [[string, (c: unknown) => Promise<unknown>]];
    for (const address of ["127.0.0.1", "::1"]) {
      await assert.rejects(
        handler({
          caller: { kind: "operator" },
          request: {
            frame: { proposal_id: "p".repeat(22), port: PORT, listen: { ...LISTEN, address } },
          },
        }),
        (e: unknown) => e instanceof ProtocolError && e.code === "bad_request",
        address,
      );
    }
    assert.deepEqual(asked, []);
  });
});

describe("the local process and its own hub.moved", () => {
  // Fails if the local process's cloud link does not ask ownMoved (local/process.ts): a commit's
  // answer lost, the hub.moved the old hub pushes for this machine's hand-over would then point
  // this device at the new hub's LAN address instead of 127.0.0.1, and handover.json would stay
  // `committing`.
  it("claimed: 127.0.0.1, the commit recorded", async (t) => {
    const sb = new Sandbox(t);
    const old = makeCertificate("old-hub");
    const neu = makeCertificate("new-hub");
    const key = deviceKey(sb.home);
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:1",
      device_id: key.thumbprint,
      device_name: "other",
      mode: "lan",
      certificate: old.der.toString("base64url"),
      fingerprint: certificateFingerprint(old.der),
      network_id: NETWORK,
      epoch: 1,
    });
    const address = "https://192.0.2.7:7443";
    const dir = prepareHome(hubDir(sb.home), undefined, { socket: false }).path;
    writeAcceptRecord(dir, {
      v: 1,
      proposal_id: "p".repeat(22),
      stage: "committing",
      address,
      fingerprint: certificateFingerprint(neu.der),
      port: 7443,
      old_certificate: old.der.toString("base64url"),
      old_epoch: 1,
    });
    let handlers: readonly CloudHandler[] | null = null;
    const makeLink = (lp: LinkParams): Link => {
      handlers = lp.handlers ?? [];
      return {
        state: "connected",
        start() {},
        stop() {},
        wake() {},
        connectNow() {},
        request: async () => ({}),
        skew: () => null,
      } as unknown as Link;
    };
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}, undefined, makeLink),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    await until(() => handlers !== null, 10_000);
    const at = Math.floor(Date.now() / 1000);
    const moved = signMoved(old.keyPem, {
      v: 1,
      network_id: NETWORK,
      epoch: 2,
      address,
      fingerprint: certificateFingerprint(neu.der),
      certificate: neu.der.toString("base64url"),
      at,
      exp: at + 3600,
    });
    const taken = (handlers as unknown as readonly CloudHandler[]).some(
      (h) => h.event?.({ event: "hub.moved", moved }) === true,
    );
    assert.ok(taken);
    await new Promise((res) => setImmediate(res));
    const f = readCloudFile(sb.home);
    assert.equal(f.kind === "present" ? f.file.origin : null, "https://127.0.0.1:7443");
    assert.equal(readAcceptRecord(dir)?.stage, "committed");
  });
});

/**
 * An old hub's control channel made here: hub.transfer streams `chunks` (then done, with their
 * digest or `o.digest`; never done with `o.hold`); anything else refused. What was asked, and
 * how many times the stream was closed.
 */
function fakeOldHub(
  chunks: { table: string; rows: Record<string, unknown>[] }[],
  o: { digest?: string; hold?: boolean } = {},
) {
  let closed = 0;
  const asked: string[] = [];
  const port: HubPort = {
    request: async (op) => {
      asked.push(op);
      return { ok: false, error: { code: "not_allowed", message: "not here" } };
    },
    openStream: async (op, _params, h) => {
      asked.push(op);
      const seqd = chunks.map((c, i) => ({ seq: i + 1, ...c }));
      const hash = createHash("sha256");
      for (const c of seqd) hash.update(chunkBytes(c));
      const digest = o.digest ?? hash.digest("base64url");
      setImmediate(() => {
        for (const c of seqd) h.onEvent({ event: "hub.chunk", stream: "s", ...c });
        if (o.hold !== true) {
          h.onEvent({ event: "hub.chunk", stream: "s", seq: seqd.length + 1, done: true, digest });
        }
      });
      return {
        close: () => {
          closed++;
        },
      };
    },
  };
  return { port, asked, closed: () => closed };
}

describe("one hand-over at a time; what a run may remove (review of #191)", () => {
  // Fails if a second hub.accept while one runs (the command line interrupted and run again) is
  // not refused before it touches anything: it would remove the first's files under it, and the
  // network be handed to a hub with no key. The first must finish as if alone.
  it("a second while the first runs: refused, the first unharmed", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const opts = {
      home,
      addressCheck: LOOPBACK_TOO,
      hub: portOver(m.maria),
      spawn: async () => ({ ok: true as const, pid: 11 }),
    };
    const first = acceptHandover(opts, m.id, LISTEN, PORT);
    await new Promise((res) => setTimeout(res, 3));
    await assert.rejects(
      acceptHandover({ ...opts, hub: portOver(m.maria) }, m.id, LISTEN, PORT),
      /under way in the local process now/,
    );
    const out = await first;
    assert.equal(out.epoch, 2);
    assert.equal(readAcceptRecord(hubDir(home))?.stage, "started");
    assert.equal(readHub(hubDir(home))?.file.epoch, 2);
  });

  // Fails if a record `started` whose hub is gone (this machine handed it over again, and it
  // retired) keeps this machine from taking a hub over again, or if one whose hub is here is
  // taken for a hand-over to go on with (a false success, pid 0).
  it("`started`: gone with its hub; with its hub, this machine is the hub", async (t) => {
    const r = await rig(t);
    const home = targetHome(t, r);
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    writeRecord(dir, { proposal_id: "q".repeat(22), stage: "started", fingerprint: "f" });
    assert.equal(acceptCheck(home), null);
    assert.equal(existsSync(join(dir, "handover.json")), false);
    initHub(dir, { networkId: NETWORK, port: 0, listen: LISTEN });
    writeRecord(dir, { proposal_id: "q".repeat(22), stage: "started", fingerprint: "f" });
    assert.throws(() => acceptCheck(home), /the hub already \(hand-over q{22} done\)/);
  });
});

describe("what the target takes from the transfer (review of #191)", () => {
  const run = (t: TestContext, r: Rig, hub: HubPort, extra: Partial<AcceptOptions> = {}) =>
    acceptHandover(
      { home: targetHome(t, r), addressCheck: LOOPBACK_TOO, hub, ...extra },
      "z".repeat(22),
      LISTEN,
      PORT,
    );

  // Fails if rows a table is not handed over with (HANDED_OVER's where) are written: another
  // meta key (lan_schema 999 would leave a database no hub opens) or a pending proposal.
  it("rows outside HANDED_OVER's where: refused, nothing kept", async (t) => {
    const r = await rig(t);
    for (const chunk of [
      { table: "meta", rows: [{ key: "lan_schema", value: "999" }] },
      { table: "proposals", rows: [{ proposal_id: "p".repeat(22), state: "pending" }] },
    ]) {
      const old = fakeOldHub([chunk]);
      const home = targetHome(t, r);
      await assert.rejects(
        acceptHandover(
          { home, addressCheck: LOOPBACK_TOO, hub: old.port },
          "z".repeat(22),
          LISTEN,
          PORT,
        ),
        /not handed over \(only /,
        chunk.table,
      );
      assert.equal(existsSync(join(hubDir(home), "hub.json")), false, chunk.table);
    }
  });

  // Fails if chunks whose digest is not the stream's are written.
  it("a digest not its chunks': refused", async (t) => {
    const r = await rig(t);
    const old = fakeOldHub([{ table: "users", rows: [] }], { digest: "A".repeat(43) });
    await assert.rejects(run(t, r, old.port), /digest is not its chunks'/);
  });

  // Fails if a transfer larger than the limit, or one never done, is waited on or kept: refused,
  // and its stream closed.
  it("too large, or not done in time: refused, the stream closed", async (t) => {
    const r = await rig(t);
    const big = fakeOldHub([{ table: "users", rows: [{ id: "x".repeat(64) }] }]);
    await assert.rejects(run(t, r, big.port, { transferMaxBytes: 32 }), /larger than 32 bytes/);
    await new Promise((res) => setImmediate(res));
    assert.equal(big.closed(), 1);
    const slow = fakeOldHub([], { hold: true });
    await assert.rejects(run(t, r, slow.port, { transferMs: 50 }), /not done in time/);
    await new Promise((res) => setImmediate(res));
    assert.equal(slow.closed(), 1);
  });

  // Fails if a hub.moved is claimed as this hand-over's before its commit was sent: none can be
  // ours then.
  it("ownMoved before the commit: not ours", async (t) => {
    const r = await rig(t);
    const home = targetHome(t, r);
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    const content = {
      address: `https://127.0.0.1:${PORT}`,
      fingerprint: "f".repeat(43),
    } as unknown as MovedContent;
    for (const stage of ["initialized", "transferred"]) {
      writeRecord(dir, { proposal_id: "z".repeat(22), stage, fingerprint: "f".repeat(43) });
      assert.equal(ownMoved(home, {}, content, LOOPBACK_TOO), null, stage);
    }
  });

  // Fails if a new hub that did not start in time keeps the next hub accept from going on: its
  // own port, taken by now (by it, say), would be probed and refused. Committed, it is not
  // probed again; hub status says where the hand-over stands meanwhile.
  it("committed, not started: hub status says so; again, the port not probed", async (t) => {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    const base = { home, addressCheck: LOOPBACK_TOO, hub: portOver(m.maria) };
    await assert.rejects(
      acceptHandover(
        { ...base, spawn: async () => ({ ok: false as const, reason: "slow" }) },
        m.id,
        LISTEN,
        PORT,
      ),
      /did not start: slow/,
    );
    assert.deepEqual((await hubStatus(dir))?.handover, {
      proposal_id: m.id,
      stage: "committed",
      next: "the network is this machine's: batolin hub accept finishes it",
    });
    const taken = createServer();
    await new Promise<void>((res) => taken.listen(PORT, "127.0.0.1", () => res()));
    t.after(() => taken.close());
    const out = await acceptHandover(
      { ...base, spawn: async () => ({ ok: true as const, pid: 12 }) },
      m.id,
      LISTEN,
      PORT,
    );
    assert.equal(out.pid, 12);
    assert.equal((await hubStatus(dir))?.handover, null);
  });
});

describe("a new hub started by an earlier run (review of #191)", () => {
  // Fails if a new hub already running (an earlier run's, its start timed out and it came up) is
  // started a second time, or one that comes up just after its start timed out is taken for not
  // started: the hand-over then never finishes.
  it("running already: taken; up after a timed-out start: taken", async (t) => {
    for (const late of [false, true]) {
      const r = await rig(t, { addressCheck: LOOPBACK_TOO });
      const m = await moving(r);
      const home = targetHome(t, r);
      let spawned = 0;
      let up = !late;
      const out = await acceptHandover(
        {
          home,
          addressCheck: LOOPBACK_TOO,
          hub: portOver(m.maria),
          running: async () => (up ? { pid: 77, epoch: 2 } : null),
          spawn: async () => {
            spawned++;
            up = true;
            return { ok: false as const, reason: "it did not answer within 10 s" };
          },
        },
        m.id,
        LISTEN,
        PORT,
      );
      assert.equal(out.pid, 77, String(late));
      assert.equal(spawned, late ? 1 : 0, String(late));
      assert.equal(readAcceptRecord(hubDir(home))?.stage, "started");
    }
  });
});

describe("the local process restarted mid-commit (review of #191)", () => {
  type HubAccept = typeof import("../../src/local/hub-accept.ts");
  let fresh = 0;
  /** hub-accept.ts anew, as a restarted local process has it: no hand-over claimed in memory. */
  const restarted = async (): Promise<HubAccept> => {
    const spec = `../../src/local/hub-accept.ts?restarted=${++fresh}`;
    return (await import(spec)) as HubAccept;
  };

  /**
   * A hand-over left `committing` by a local process that never came back from its commit (the
   * commit sent and, with `answered`, answered by the old hub; its answer never taken).
   */
  async function leftCommitting(
    t: TestContext,
    o: { answered: boolean; k?: ReturnType<typeof clock>; sweepMs?: number },
  ) {
    const r = await rig(t, {
      addressCheck: LOOPBACK_TOO,
      ...(o.k === undefined ? {} : { now: o.k.now, sweepMs: o.sweepMs ?? 3_600_000 }),
    });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    const first = portOver(m.maria);
    const real = first.request;
    let committed = false;
    let moved: { content: string; signature: string } | null = null;
    first.request = async (op, params) => {
      if (op !== "hub.transfer.commit") return real(op, params);
      if (o.answered) {
        moved = result(await real(op, params))["moved"] as { content: string; signature: string };
      }
      committed = true;
      return new Promise(() => {});
    };
    void acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: first }, m.id, LISTEN, PORT);
    await until(() => committed, 20_000);
    assert.equal(readAcceptRecord(dir)?.stage, "committing");
    const before = {
      fingerprint: readAcceptRecord(dir)?.fingerprint,
      certificate: readHub(dir)?.file.certificate.fingerprint,
      control: readFileSync(join(dir, "control.db")).length,
    };
    return { r, m, home, dir, before, moved: () => moved };
  }

  // Fails if a restarted local process, finding a hand-over `committing` (its claim in memory
  // gone with the old process), begins it again or removes what was made: that would hand the
  // network, committed already, to a hub with another key or no state. The commit never reached
  // the old hub: it is the one under way, the same commit is sent again (nothing streamed
  // again), the old hub's hub.moved taken, and the hand-over finished on the files made before.
  it("committing, the commit lost: the same commit again; finished on the same files", async (t) => {
    const s = await leftCommitting(t, { answered: false });
    const B = await restarted();
    assert.deepEqual(B.acceptCheck(s.home), { proposal_id: s.m.id, stage: "committing" });
    const second = portOver(s.m.maria);
    const asked: string[] = [];
    const real = second.request;
    second.request = async (op, params) => {
      asked.push(op);
      return real(op, params);
    };
    const realStream = second.openStream;
    second.openStream = async (op, params, h) => {
      asked.push(op);
      return realStream(op, params, h);
    };
    const out = await B.acceptHandover(
      {
        home: s.home,
        addressCheck: LOOPBACK_TOO,
        hub: second,
        spawn: async () => ({ ok: true as const, pid: 21 }),
      },
      s.m.id,
      LISTEN,
      PORT,
    );
    assert.deepEqual(asked, ["hub.transfer.commit"], "the same commit, nothing streamed again");
    assert.equal(out.epoch, 2);
    assert.equal(out.fingerprint, s.before.fingerprint, "the same new hub: not begun again");
    assert.equal(readHub(s.dir)?.file.certificate.fingerprint, s.before.certificate);
    assert.ok(readFileSync(join(s.dir, "control.db")).length >= s.before.control, "kept");
    assert.equal(readAcceptRecord(s.dir)?.stage, "started");
  });

  // Fails if, the commit taken by the old hub before the restart (it is moved: it pushes its
  // hub.moved to whoever connects and answers nothing more), the restarted local process does
  // not take that hub.moved as the commit's (ownMoved, from its cloud link) and finish on the
  // files made before the restart, asking the old hub nothing.
  it("committing, the commit taken: the pushed hub.moved claimed; finished, nothing asked", async (t) => {
    const s = await leftCommitting(t, { answered: true });
    const B = await restarted();
    assert.deepEqual(B.acceptCheck(s.home), { proposal_id: s.m.id, stage: "committing" });
    const moved = s.moved();
    assert.ok(moved !== null);
    const content = JSON.parse(Buffer.from(moved.content, "base64url").toString()) as MovedContent;
    assert.equal(B.ownMoved(s.home, moved, content, LOOPBACK_TOO), `https://127.0.0.1:${PORT}`);
    assert.equal(readAcceptRecord(s.dir)?.stage, "committed");
    const asked: string[] = [];
    const nothing: HubPort = {
      request: async (op) => {
        asked.push(op);
        throw new Error("the old hub is moved");
      },
      openStream: async (op) => {
        asked.push(op);
        throw new Error("the old hub is moved");
      },
    };
    const out = await B.acceptHandover(
      {
        home: s.home,
        addressCheck: LOOPBACK_TOO,
        hub: nothing,
        spawn: async () => ({ ok: true as const, pid: 22 }),
      },
      s.m.id,
      LISTEN,
      PORT,
    );
    assert.deepEqual(asked, []);
    assert.equal(out.fingerprint, s.before.fingerprint);
    assert.equal(readHub(s.dir)?.file.certificate.fingerprint, s.before.certificate);
    assert.equal(readAcceptRecord(s.dir)?.stage, "started");
  });

  // Fails if a `committing` hand-over is removed for anything but the old hub's transfer_failed
  // (it unfroze: the network is its own still), or kept when it says so.
  it("removed on transfer_failed only", async (t) => {
    const k = clock();
    const s = await leftCommitting(t, { answered: false, k });
    const B = await restarted();
    const offline: HubPort = {
      request: async () => {
        throw new ProtocolError("offline", "the connection went", { sent: true });
      },
      openStream: async () => {
        throw new Error("not to be opened");
      },
    };
    await assert.rejects(
      B.acceptHandover(
        { home: s.home, addressCheck: LOOPBACK_TOO, hub: offline },
        s.m.id,
        LISTEN,
        PORT,
      ),
      // Said too: what to do then, with whether it was sent still told.
      (e: unknown) =>
        e instanceof ProtocolError &&
        e.code === "offline" &&
        e.extra["sent"] === true &&
        /went\. Run batolin hub accept again on this computer/.test(e.message),
    );
    assert.equal(readAcceptRecord(s.dir)?.stage, "committing", "kept: no answer is no failure");
    assert.ok(existsSync(join(s.dir, "control.db")));
    // The old hub unfreezes; its answer to the commit is transfer_failed: then removed.
    k.advance(TRANSFER_MS);
    await assert.rejects(
      B.acceptHandover(
        { home: s.home, addressCheck: LOOPBACK_TOO, hub: portOver(s.m.maria) },
        s.m.id,
        LISTEN,
        PORT,
      ),
      (e: unknown) => e instanceof ProtocolError && e.code === "transfer_failed",
    );
    for (const f of ["hub.json", "handover.json", "control.db", "key.pem"]) {
      assert.equal(existsSync(join(s.dir, f)), false, f);
    }
  });

  /** The old hub's control channel, each op it is asked recorded. */
  const asking = (port: HubPort) => {
    const asked: string[] = [];
    const real = port.request;
    port.request = async (op, params) => {
      asked.push(op);
      return real(op, params);
    };
    return { port, asked };
  };
  const gone: HubPort = {
    request: async () => {
      throw new ProtocolError("offline", "the cloud cannot be reached now", { sent: false });
    },
    openStream: async () => {
      throw new Error("not to be opened");
    },
  };
  const kept = (dir: string) => {
    assert.equal(readAcceptRecord(dir)?.stage, "committing");
    assert.ok(existsSync(join(dir, "control.db")), "what was made kept");
  };
  const removed = (dir: string) => {
    for (const f of ["hub.json", "handover.json", "control.db", "key.pem", "cert.pem"]) {
      assert.equal(existsSync(join(dir, f)), false, f);
    }
  };
  const refused = (re: RegExp) => (e: unknown) =>
    e instanceof ProtocolError && e.code === "not_allowed" && re.test(e.message);

  // Fails if giving up a `committing` hand-over sends the commit again (the old hub, still
  // waiting, would then complete it), or removes it while the old hub is still moving; or keeps
  // it once the old hub unfroze (its hub.handover failed, transfer_failed), read as the target
  // device, which is maria's (another account than the hand-over's initiator).
  it("give up, committing: refused while the old hub waits; removed once it unfroze", async (t) => {
    const k = clock();
    const s = await leftCommitting(t, { answered: false, k, sweepMs: 20 });
    const B = await restarted();
    const a = asking(portOver(s.m.maria));
    await assert.rejects(
      B.abandonHandover({ home: s.home, hub: a.port }, undefined, true),
      refused(/still waiting for this commit/),
    );
    assert.deepEqual(a.asked, ["proposal.show"], "read only: the commit not sent again");
    kept(s.dir);
    k.advance(TRANSFER_MS);
    await until(async () => {
      const shown = result(await s.m.maria.ask("proposal.show", { proposal_id: s.m.id }));
      return shown["state"] === "failed";
    }, 10_000);
    const out = await B.abandonHandover({ home: s.home, hub: a.port }, s.m.id, false);
    assert.deepEqual(out, { proposal_id: s.m.id, stage: "committing" });
    assert.ok(!a.asked.includes("hub.transfer.commit"));
    removed(s.dir);
  });

  // Fails if, the old hub not reached, a `committing` hand-over is given up without the person's
  // word that it is gone (offline, nothing touched), or kept with it.
  it("give up, committing, the old hub gone: only on the person's word", async (t) => {
    const s = await leftCommitting(t, { answered: false });
    const B = await restarted();
    await assert.rejects(
      B.abandonHandover({ home: s.home, hub: gone }, undefined, false),
      (e: unknown) => e instanceof ProtocolError && e.code === "offline",
    );
    kept(s.dir);
    assert.deepEqual(await B.abandonHandover({ home: s.home, hub: gone }, undefined, true), {
      proposal_id: s.m.id,
      stage: "committing",
    });
    removed(s.dir);
  });

  // Fails if a hand-over whose commit the old hub took is given up: its hub.moved pushed as the
  // old hub is reached (followMoved, recorded `committed`) wins over the person's word that it is
  // gone; and a `committed` one is refused, the network being this machine's.
  it("give up, the old hub moved: refused, even on the person's word", async (t) => {
    const s = await leftCommitting(t, { answered: true });
    const B = await restarted();
    const moved = s.moved();
    assert.ok(moved !== null);
    const content = JSON.parse(Buffer.from(moved.content, "base64url").toString()) as MovedContent;
    // Reached, it pushes its hub.moved, then ends the connection: nothing answered.
    const pushing: HubPort = {
      request: async () => {
        B.ownMoved(s.home, moved, content, LOOPBACK_TOO);
        throw new ProtocolError("offline", "the connection went", { sent: true });
      },
      openStream: async () => {
        throw new Error("not to be opened");
      },
    };
    await assert.rejects(
      B.abandonHandover({ home: s.home, hub: pushing }, undefined, true),
      refused(/batolin hub accept finishes it/),
    );
    assert.equal(readAcceptRecord(s.dir)?.stage, "committed");
    await assert.rejects(
      B.abandonHandover({ home: s.home, hub: gone }, undefined, true),
      refused(/batolin hub accept finishes it/),
    );
    assert.ok(existsSync(join(s.dir, "control.db")));
  });
});

describe("a committed hand-over's hub and its epoch (second review of #191)", () => {
  /** A hand-over to ::1 committed (its answer lost, the pushed hub.moved claimed), not finished. */
  async function committedOnly(t: TestContext) {
    const r = await rig(t, { addressCheck: LOOPBACK_TOO });
    const m = await moving(r);
    const home = targetHome(t, r);
    const dir = hubDir(home);
    const listen = { ...LISTEN, address: "::1" };
    const port = portOver(m.maria, { loseCommitReply: true });
    await assert.rejects(
      acceptHandover({ home, addressCheck: LOOPBACK_TOO, hub: port }, m.id, listen, PORT),
      /went/,
    );
    const lost = result(port.replies.at(-1) as Record<string, unknown>)["moved"] as {
      content: string;
      signature: string;
    };
    const content = JSON.parse(Buffer.from(lost.content, "base64url").toString()) as MovedContent;
    assert.equal(ownMoved(home, lost, content, LOOPBACK_TOO), `https://127.0.0.1:${PORT}`);
    assert.equal(readAcceptRecord(dir)?.stage, "committed");
    return { home, dir, m, listen, content };
  }

  // Fails if a hub committed to but whose files are still at the old epoch (hub accept's last
  // step not done) can be started by hand: it would run at the old epoch, and its next
  // hand-over's hub.moved be refused by every device. Once its files are at the new epoch it
  // starts, and says that epoch where a process of this user asks.
  it("hub start before the last step: refused; after it: runs at the new epoch", async (t) => {
    const s = await committedOnly(t);
    assert.equal(readHub(s.dir)?.file.epoch, 1);
    await assert.rejects(
      startLanHub(s.dir, { log: () => {} }),
      /not finished: batolin hub accept finishes it/,
    );
    const hub = readHub(s.dir);
    assert.ok(hub !== null);
    writeHubFile(s.dir, { ...hub.file, epoch: s.content.epoch });
    const started = await startLanHub(s.dir, { log: () => {} });
    t.after(() => started.close());
    assert.deepEqual(await runningHubAt(s.dir), { pid: process.pid, epoch: 2 });
  });

  // Fails if hub accept's last step takes over a hub running here at another epoch than the
  // hand-over's (one started by hand at the old epoch): refused, nothing started.
  it("a hub running at the old epoch: not taken", async (t) => {
    const s = await committedOnly(t);
    let spawned = 0;
    await assert.rejects(
      acceptHandover(
        {
          home: s.home,
          addressCheck: LOOPBACK_TOO,
          hub: portOver(s.m.maria),
          running: async () => ({ pid: 5, epoch: 1 }),
          spawn: async () => {
            spawned++;
            return { ok: true as const, pid: 6 };
          },
        },
        s.m.id,
        s.listen,
        PORT,
      ),
      /a hub runs here at epoch 1, not the hand-over's 2/,
    );
    assert.equal(spawned, 0);
    assert.notEqual(readAcceptRecord(s.dir)?.stage, "started");
  });
});

describe("hub accept on the command line (review of #191)", () => {
  // Fails if a proposal id the hub lists is used (and later written into messages) without
  // being checked to be one: refused, nothing else asked.
  it("a listed id that is not one: refused", async (t) => {
    const c = cli(t, (op) =>
      op === "hub.accept(check)"
        ? { under_way: null }
        : op === "cloud.control:proposal.list"
          ? [{ proposal_id: "\u001b[2Jnot-an-id", kind: "hub.handover" }]
          : new Error(`not expected: ${op}`),
    );
    await assert.rejects(c.run(null), /listed a proposal id that is not one/);
    assert.deepEqual(c.sent, ["hub.accept(check)", "cloud.control:proposal.list"]);
  });

  /** A device joined to a LAN hub, and hub accept run on a context made here. */
  function cli(
    t: TestContext,
    answer: (op: string, params: Record<string, unknown>) => unknown,
    controller = new AbortController(),
    language: "en" | "zh" = "en",
  ) {
    const sb = new Sandbox(t);
    const cert = makeCertificate("hub");
    writeCloudFile(sb.home, {
      origin: "https://192.0.2.7:7443",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "other",
      mode: "lan",
      certificate: cert.der.toString("base64url"),
      fingerprint: certificateFingerprint(cert.der),
      network_id: NETWORK,
      epoch: 1,
    });
    hubAcceptHooks.probe = async () => null;
    t.after(() => {
      hubAcceptHooks.probe = listenErrorNow;
    });
    const sent: string[] = [];
    const err: string[] = [];
    const texts: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const client = {
      request: async (op: string, params: Record<string, unknown>) => {
        const name =
          op === "cloud.control"
            ? `cloud.control:${String(params["operation"])}`
            : params["check"] === true
              ? `${op}(check)`
              : op;
        sent.push(name);
        const a = answer(name, params);
        if (a instanceof Error) throw a;
        return a;
      },
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { [HOME_ENV]: sb.home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr,
      signal: controller.signal,
      json: true,
      inHostSession: async () => false,
      language: async () => language,
      connect: async () => client,
      emit: (_: unknown, text: () => string) => {
        texts.push(text());
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    const run = (id: string | null = "h".repeat(22)) =>
      hubAccept.run(ctx, {
        values: { "same-user": true, listen: `192.0.2.7:${PORT}` } as never,
        positionals: id === null ? [] : [id],
      });
    return { run, sent, err, texts, home: sb.home };
  }

  // Fails if a hand-over to another device is confirmed (or anything sent past showing it):
  // refused before the passphrase, the old hub not frozen, hub.accept never asked.
  it("a hand-over to another device: refused, nothing sent", async (t) => {
    const id = "h".repeat(22);
    const c = cli(t, (op) =>
      op === "hub.accept(check)"
        ? { under_way: null }
        : op === "cloud.control:proposal.show"
          ? {
              state: "pending",
              content: { proposal_id: id, kind: "hub.handover", params: { device: "elsewhere" } },
            }
          : new Error(`not expected: ${op}`),
    );
    await assert.rejects(c.run(id), /another computer than this one: nothing sent/);
    assert.deepEqual(c.sent, ["hub.accept(check)", "cloud.control:proposal.show"]);
  });

  // Fails if what the local process refuses in its check (a hub here, a hand-over running) is
  // found only after the hand-over is confirmed: nothing else is sent.
  it("refused by the local process's check: nothing confirmed", async (t) => {
    const c = cli(t, (op) =>
      op === "hub.accept(check)"
        ? new RequestError({ code: "not_allowed", message: "this machine is a hub already" })
        : new Error(`not expected: ${op}`),
    );
    await assert.rejects(c.run(), /a hub already/);
    assert.deepEqual(c.sent, ["hub.accept(check)"]);
  });

  // Fails if hub accept, interrupted while the local process goes on, does not tell the person
  // so, and where to see it; if a hand-over under way for this proposal is confirmed again; or
  // if its port is probed past the commit.
  it("interrupted: the local process goes on, hub status shows it", async (t) => {
    const controller = new AbortController();
    const c = cli(
      t,
      (op) => {
        if (op === "hub.accept(check)") {
          return { under_way: { proposal_id: "h".repeat(22), stage: "committing" } };
        }
        if (op === "local.status") return { cloud: { state: "connected" } };
        if (op === "hub.accept") {
          controller.abort();
          return new Error("aborted");
        }
        return new Error(`not expected: ${op}`);
      },
      controller,
    );
    // Past the commit here: its port is the new hub's own, not probed (it would say taken).
    const dir = prepareHome(hubDir(c.home), undefined, { socket: false }).path;
    writeRecord(dir, { proposal_id: "h".repeat(22), stage: "committing", fingerprint: "f" });
    hubAcceptHooks.probe = async () => "EADDRINUSE";
    await assert.rejects(c.run(), /aborted/);
    assert.deepEqual(c.sent, ["hub.accept(check)", "local.status", "hub.accept"]);
    assert.doesNotMatch(c.err.join(""), /waiting/, "connected already: nothing waited for");
    assert.match(c.err.join(""), /local process goes on with the hand-over; batolin hub status/);
  });

  // Fails if a person whose system is Chinese reads an English sentence once the hub is here, or is
  // not told what an earlier backup is worth now; if a port that is taken is not said with its code;
  // or if what is refused is not in Chinese.
  it("in Chinese, whole", async (t) => {
    const answers = (op: string) => {
      if (op === "hub.accept(check)") {
        return { under_way: { proposal_id: "h".repeat(22), stage: "committed" } };
      }
      return op === "hub.accept"
        ? { address: "192.0.2.7:7443", fingerprint: "f".repeat(43), epoch: 2, pid: 42 }
        : new Error(`not expected: ${op}`);
    };
    const c = cli(t, answers, undefined, "zh");
    assert.equal(await c.run(), EXIT.ok, c.err.join(""));
    const lines = (c.texts[0] ?? "").split("\n");
    assert.equal(lines[0], "这台电脑现在是中枢了（pid 42），地址 192.0.2.7:7443");
    assert.match(lines.at(-1) ?? "", /^从以前的备份恢复出来的中枢，你的电脑都不认了。现在重做一份/);
    for (const line of lines) assert.match(line, /\p{Script=Han}/u, line);
    hubAcceptHooks.probe = async () => "EADDRINUSE";
    await assert.rejects(
      c.run(),
      /192\.0\.2\.7 的端口 \d+ 监听不了（EADDRINUSE）。用 --listen 换一个/,
    );
    // What is read before the passphrase: the page, in the language the rest is in.
    const id = "h".repeat(22);
    let me = "";
    const asked = cli(
      t,
      (op) =>
        op === "hub.accept(check)"
          ? { under_way: null }
          : op === "cloud.control:proposal.show"
            ? {
                state: "pending",
                content: {
                  ...{ proposal_id: id, kind: "hub.handover" },
                  initiator: { user: "lan:joseph", device: "d", device_name: "box" },
                  params: { device: me, device_name: "other", user: "lan:joseph" },
                },
              }
            : new Error(`not expected: ${op}`),
      undefined,
      "zh",
    );
    me = deviceKey(asked.home).thumbprint;
    await asked.run(id).catch(() => {});
    assert.match(asked.err.join(""), /把这个局域网中枢移交给 lan:joseph 的一台电脑/);
    assert.doesNotMatch(asked.err.join(""), /hand this LAN hub over/);
    const none = cli(
      t,
      (op) => (op === "hub.accept(check)" ? { under_way: null } : []),
      undefined,
      "zh",
    );
    assert.equal(await none.run(null), EXIT.error);
    assert.deepEqual(none.texts, ["没有要移交给这台电脑的中枢"]);
  });

  // Fails if hub accept, run again right after the connection to the old hub went (as its error
  // says to), fails at once with offline, instead of having the device connect now, saying what
  // it waits for, and going on once connected; or waits when the old hub is needed no more
  // (committed; its hub.moved come meanwhile: it may never be back); or, not connected in time,
  // does not ask at all (hub.accept says offline).
  it("a hand-over under way, not connected: waited for, while it is needed", async (t) => {
    const resume = async (o: { stages: string[]; states: string[]; ms?: number }) => {
      const { stages, states } = o;
      const next = (list: string[]) => (list.length > 1 ? list.shift() : list[0]) as string;
      const c = cli(t, (op) => {
        if (op === "hub.accept(check)") {
          return { under_way: { proposal_id: "h".repeat(22), stage: next(stages) } };
        }
        if (op === "local.status") return { cloud: { state: next(states) } };
        if (op === "device.connect") return {};
        if (op === "hub.accept") return { address: "a", fingerprint: "f", epoch: 2, pid: 1 };
        return new Error(`not expected: ${op}`);
      });
      const dir = prepareHome(hubDir(c.home), undefined, { socket: false }).path;
      writeRecord(dir, { proposal_id: "h".repeat(22), stage: "committing", fingerprint: "f" });
      hubWaitHooks.waitMs = o.ms ?? 60_000;
      hubWaitHooks.lookMs = 20;
      try {
        await c.run();
      } finally {
        hubWaitHooks.waitMs = HUB_WAIT_MS;
        hubWaitHooks.lookMs = HUB_LOOK_MS;
      }
      assert.equal(c.sent.at(-1), "hub.accept", "asked in the end");
      const count = (op: string) => c.sent.filter((s) => s === op).length;
      return {
        connects: count("device.connect"),
        said: /waiting for the conn/.test(c.err.join("")),
      };
    };
    const back = await resume({
      stages: ["committing"],
      states: ["offline", "connecting", "connected"],
    });
    assert.deepEqual(back, { connects: 1, said: true });
    const done = await resume({ stages: ["committed"], states: ["offline"] });
    assert.deepEqual(done, { connects: 0, said: false }, "the old hub needed no more");
    // Seen by a look while waiting: the wait ends there, not at its limit.
    const stages = ["committing", "committing", "committed"];
    const moved = await resume({ stages, states: ["offline"], ms: 3_000 });
    assert.deepEqual(moved, { connects: 1, said: true });
    assert.equal(stages.length, 1, "its hub.moved, come meanwhile, looked for");
    const late = await resume({ stages: ["committing"], states: ["offline"], ms: 300 });
    assert.deepEqual(late, { connects: 1, said: true }, "not in time: asked all the same");
  });
});

describe("giving a hand-over up before its commit (5.11 放弃接手)", () => {
  /** A target's hub directory with a hand-over at `stage`, as begin and transfer leave it. */
  function leftAt(t: TestContext, stage: string) {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-abandon-")));
    chmodSync(top, 0o700);
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    const hub = initHub(dir, { networkId: NETWORK, port: PORT, listen: LISTEN });
    writeRecord(dir, {
      proposal_id: "P".repeat(22),
      stage,
      fingerprint: hub.file.certificate.fingerprint,
    });
    return { home, dir };
  }
  const untouched: HubPort = {
    request: async (op) => {
      throw new Error(`the old hub asked ${op}`);
    },
    openStream: async (op) => {
      throw new Error(`the old hub asked ${op}`);
    },
  };

  // Fails if a hand-over the commit was never sent for is not removed outright (the network is
  // the old hub's still, and it unfreezes in time), or the old hub is asked anything for it.
  it("initialized, transferred: removed, nothing asked", async (t) => {
    for (const stage of ["initialized", "transferred"]) {
      const s = leftAt(t, stage);
      const { abandonHandover } = await import("../../src/local/hub-accept.ts");
      assert.deepEqual(await abandonHandover({ home: s.home, hub: untouched }, undefined, false), {
        proposal_id: "P".repeat(22),
        stage,
      });
      for (const f of ["hub.json", "handover.json", "key.pem", "cert.pem"]) {
        assert.equal(existsSync(join(s.dir, f)), false, `${stage}: ${f}`);
      }
    }
  });

  // Fails if a `committed` hand-over (its hub.moved checked: the network is this machine's) is
  // given up, or the old hub asked anything for it, whatever it would answer.
  it("committed: refused, nothing asked", async (t) => {
    const { abandonHandover } = await import("../../src/local/hub-accept.ts");
    const s = leftAt(t, "committed");
    const unfrozen: HubPort = {
      request: async (op) => {
        throw new Error(`the old hub asked ${op}`);
      },
      openStream: async () => {
        throw new Error("not to be opened");
      },
    };
    await assert.rejects(
      abandonHandover({ home: s.home, hub: unfrozen }, undefined, true),
      (e: unknown) =>
        e instanceof ProtocolError &&
        e.code === "not_allowed" &&
        /batolin hub accept finishes it/.test(e.message),
    );
    assert.ok(existsSync(join(s.dir, "handover.json")));
    assert.ok(existsSync(join(s.dir, "hub.json")));
  });

  // Fails if there being no hand-over, or another proposal's, is not not_found with nothing
  // touched.
  it("none, or another proposal's: not_found", async (t) => {
    const { abandonHandover } = await import("../../src/local/hub-accept.ts");
    const s = leftAt(t, "transferred");
    await assert.rejects(
      abandonHandover({ home: s.home, hub: untouched }, "Q".repeat(22), false),
      (e: unknown) => e instanceof ProtocolError && e.code === "not_found",
    );
    assert.ok(existsSync(join(s.dir, "handover.json")));
    rmSync(join(s.dir, "handover.json"));
    await assert.rejects(
      abandonHandover({ home: s.home, hub: untouched }, undefined, false),
      (e: unknown) => e instanceof ProtocolError && e.code === "not_found",
    );
    assert.ok(existsSync(join(s.dir, "hub.json")), "a hub with no hand-over: untouched");
  });

  /** hub status of `home`: its text and its JSON. */
  async function statusOf(home: string): Promise<{ text: string; json: Record<string, unknown> }> {
    const run = async (json: boolean) => {
      const out: string[] = [];
      const stdout = new PassThrough();
      stdout.on("data", (d: Buffer) => out.push(d.toString()));
      const code = await main(
        ["hub", "status", ...(json ? ["--json"] : [])],
        {
          env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
          stdin: Readable.from([]),
          stdout,
          stderr: new PassThrough(),
          inHostSession: async () => false,
        },
        COMMANDS,
      );
      assert.equal(code, EXIT.ok);
      return out.join("");
    };
    return { text: await run(false), json: JSON.parse(await run(true)) };
  }

  // Fails if a removal interrupted half-way leaves a hand-over that hub accept would go on with
  // (a commit then sent for a hub whose files are gone: the old hub signs a hub.moved to a hub
  // that never starts). The removal is made to fail on cert.pem (a directory with a file in it):
  // handover.json is left `initialized`, hub.json gone; hub status still says the hand-over.
  it("a removal interrupted: begun again from nothing, said by hub status", async (t) => {
    const { abandonHandover, acceptCheck: check } = await import("../../src/local/hub-accept.ts");
    const s = leftAt(t, "transferred");
    rmSync(join(s.dir, "cert.pem"));
    mkdirSync(join(s.dir, "cert.pem"));
    writeFileSync(join(s.dir, "cert.pem", "x"), "x");
    await assert.rejects(abandonHandover({ home: s.home, hub: untouched }, undefined, false));
    assert.equal(readHub(s.dir), null, "hub.json removed before it stopped");
    assert.equal(readAcceptRecord(s.dir)?.stage, "initialized");
    assert.deepEqual(check(s.home), { proposal_id: "P".repeat(22), stage: "initialized" });
    const st = await statusOf(s.home);
    assert.match(st.text, /no hub on this machine/);
    assert.match(st.text, /hand-over to this machine: P{22}, initialized/);
    assert.deepEqual(st.json["handover"], {
      proposal_id: "P".repeat(22),
      stage: "initialized",
      next: "batolin hub accept goes on with it; or give it up with batolin hub accept --abandon (nothing was handed over yet)",
    });
  });

  // Fails if a commit is sent for a hand-over whose new hub's files are not all there (left by a
  // removal interrupted before this order, say): nothing sent, what is left removed.
  it("transferred, its files gone: no commit sent, removed", async (t) => {
    const s = leftAt(t, "transferred");
    const cert = makeCertificate("old-hub");
    writeCloudFile(s.home, {
      origin: "https://192.0.2.1:7443",
      device_id: "D".repeat(43),
      device_name: "box",
      mode: "lan",
      certificate: cert.der.toString("base64url"),
      fingerprint: certificateFingerprint(cert.der),
      network_id: NETWORK,
      epoch: 1,
    });
    rmSync(join(s.dir, "hub.json"));
    const asked: string[] = [];
    const port: HubPort = {
      request: async (op) => {
        asked.push(op);
        throw new Error(`the old hub asked ${op}`);
      },
      openStream: async (op) => {
        asked.push(op);
        throw new Error(`the old hub asked ${op}`);
      },
    };
    await assert.rejects(
      acceptHandover({ home: s.home, hub: port }, "P".repeat(22), LISTEN, PORT),
      /not all there .*nothing was sent/,
    );
    assert.deepEqual(asked, []);
    for (const f of ["handover.json", "key.pem", "cert.pem"]) {
      assert.equal(existsSync(join(s.dir, f)), false, f);
    }
  });

  // Fails if what the old hub shows is taken for this hand-over's state when it is another
  // proposal's (or not a hand-over): nothing removed.
  it("committing: another proposal shown, nothing taken from it", async (t) => {
    const { abandonHandover } = await import("../../src/local/hub-accept.ts");
    for (const shown of [
      { proposal_id: "Q".repeat(22), kind: "hub.handover" },
      { proposal_id: "P".repeat(22), kind: "device.revoke" },
    ]) {
      const s = leftAt(t, "committing");
      const port: HubPort = {
        request: async () => ({
          ok: true,
          result: { ...shown, state: "failed", reason: "transfer_failed" },
        }),
        openStream: async () => {
          throw new Error("not to be opened");
        },
      };
      await assert.rejects(
        abandonHandover({ home: s.home, hub: port }, undefined, false),
        /another proposal than this hand-over's/,
      );
      assert.equal(readAcceptRecord(s.dir)?.stage, "committing", JSON.stringify(shown));
      assert.ok(existsSync(join(s.dir, "hub.json")));
    }
  });

  // Fails if a stage hub status does not know is shown with a made-up next step ("undefined").
  it("hub status: a stage it does not know, no next step", async (t) => {
    const s = leftAt(t, "elsewhere");
    const st = await statusOf(s.home);
    assert.match(st.text, /hand-over to this machine: P{22}, elsewhere/);
    assert.doesNotMatch(st.text, /next:/);
    assert.equal((st.json["handover"] as { next: unknown }).next, null);
  });

  // Fails if hub status does not give the next step at each stage of a hand-over under way.
  it("hub status: the next step at each stage", async (t) => {
    const want: Record<string, RegExp> = {
      initialized: /hub accept --abandon \(nothing was handed over yet\)/,
      transferred: /hub accept --abandon \(nothing was handed over yet\)/,
      committing: /only once the old hub has unfrozen, or when it is gone/,
      committed: /the network is this machine's: batolin hub accept finishes it/,
    };
    for (const [stage, re] of Object.entries(want)) {
      const s = leftAt(t, stage);
      const out: string[] = [];
      const stdout = new PassThrough();
      stdout.on("data", (d: Buffer) => out.push(d.toString()));
      const code = await main(
        ["hub", "status"],
        {
          env: { [HOME_ENV]: s.home, PATH: process.env["PATH"] ?? "" },
          stdin: Readable.from([]),
          stdout,
          stderr: new PassThrough(),
          inHostSession: async () => false,
        },
        COMMANDS,
      );
      assert.equal(code, EXIT.ok);
      assert.match(out.join(""), new RegExp(`hand-over to this machine: P{22}, ${stage}`));
      assert.match(out.join(""), re, stage);
    }
  });
});

describe("batolin hub accept --abandon", () => {
  /** A context whose local process is hub-accept.ts's handler, the old hub `hub`. */
  function contextFor(
    home: string,
    hub: HubPort,
    interactive = false,
    language: "en" | "zh" = "en",
    typed = "",
  ) {
    const [, handler] = hubAcceptHandlers({ home, hub })[0] as [
      string,
      (c: unknown) => Promise<unknown>,
    ];
    const sent: Record<string, unknown>[] = [];
    const client = {
      request: async (op: string, params: Record<string, unknown>) => {
        assert.equal(op, "hub.accept");
        sent.push(params);
        try {
          return await handler({ caller: { kind: "operator" }, request: { frame: params } });
        } catch (e) {
          if (e instanceof ProtocolError)
            throw new RequestError({ code: e.code, message: e.message });
          throw e;
        }
      },
      close: () => {},
    } as unknown as Client;
    const err: string[] = [];
    const stderr = new PassThrough();
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const emitted: unknown[] = [];
    const texts: string[] = [];
    const ctx = {
      env: { [HOME_ENV]: home, PATH: "/usr/bin:/bin" },
      stdin: Object.assign(Readable.from(typed === "" ? [] : [typed]), { isTTY: interactive }),
      stdout: Object.assign(new PassThrough(), { isTTY: interactive }),
      stderr: Object.assign(stderr, { isTTY: interactive }),
      signal: new AbortController().signal,
      json: true,
      inHostSession: async () => false,
      language: async () => language,
      connect: async () => client,
      emit: (v: unknown, text: () => string) => {
        emitted.push(v);
        texts.push(text());
      },
      readStdin: async () => "",
    } as unknown as CommandContext;
    return { ctx, sent, err, emitted, texts };
  }
  const gone: HubPort = {
    request: async () => {
      throw new ProtocolError("offline", "the cloud cannot be reached now", { sent: false });
    },
    openStream: async () => {
      throw new Error("not to be opened");
    },
  };
  function committingHere(
    t: TestContext,
    stage: "initialized" | "transferred" | "committing" = "committing",
  ) {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-abandon-cli-")));
    chmodSync(top, 0o700);
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
    const dir = prepareHome(hubDir(home), undefined, { socket: false }).path;
    const hub = initHub(dir, { networkId: NETWORK, port: PORT, listen: LISTEN });
    writeRecord(dir, {
      proposal_id: "P".repeat(22),
      stage,
      fingerprint: hub.file.certificate.fingerprint,
    });
    return { home, dir };
  }

  // Fails if, the old hub not reached and off a terminal, giving up goes on without
  // --old-hub-gone (a usage error naming the consequence, nothing removed), or does not with it.
  it("the old hub not reached: --old-hub-gone, or a usage error", async (t) => {
    const s = committingHere(t);
    const a = contextFor(s.home, gone);
    await assert.rejects(
      hubAccept.run(a.ctx, { values: { abandon: true } as never, positionals: [] }),
      (e: unknown) =>
        e instanceof UsageError &&
        /--old-hub-gone/.test(e.message) &&
        /each has to join again/.test(e.message),
    );
    assert.deepEqual(a.sent, [{ abandon: true }]);
    assert.ok(existsSync(join(s.dir, "handover.json")), "nothing removed");
    const b = contextFor(s.home, gone);
    const code = await hubAccept.run(b.ctx, {
      values: { abandon: true, "old-hub-gone": true } as never,
      positionals: [],
    });
    assert.equal(code, EXIT.ok);
    assert.deepEqual(b.sent, [{ abandon: true }, { abandon: true, old_hub_gone: true }]);
    assert.match(b.err.join(""), /each has to join again/, "the consequence said");
    assert.equal(existsSync(join(s.dir, "handover.json")), false);
  });

  // Fails if a person who gives up is not told that the hub they have stays paused a while, with
  // messages waiting: they would take it for broken. Or is told so where it has gone on already, or
  // is gone. The --json says neither.
  it("what of the hub there is: still paused, where it is", async (t) => {
    const undone: HubPort = {
      ...gone,
      request: async () => ({
        ok: true,
        result: {
          ...{ proposal_id: "P".repeat(22), kind: "hub.handover" },
          ...{ state: "failed", reason: "transfer_failed" },
        },
      }),
    };
    for (const [stage, hub, values, paused] of [
      ["initialized", gone, {}, true],
      ["transferred", gone, {}, true],
      ["committing", undone, {}, false],
      ["committing", gone, { "old-hub-gone": true }, false],
    ] as const) {
      const s = committingHere(t, stage);
      const a = contextFor(s.home, hub);
      const all = { values: { abandon: true, ...values } as never, positionals: [] };
      assert.equal(await hubAccept.run(a.ctx, all), EXIT.ok, stage);
      const [first, second, ...rest] = (a.texts[0] ?? "").split("\n");
      assert.match(first ?? "", new RegExp(`\\(${stage}\\) is given up`));
      assert.equal(rest.length, 0);
      if (paused) {
        assert.match(
          second ?? "",
          /may still be paused.*within 10 minutes.*Messages .* wait until then/,
        );
      } else assert.equal(second, undefined, stage);
      const said = { state: "abandoned", proposal_id: "P".repeat(22), stage };
      assert.deepEqual(a.emitted, [said]);
    }
  });

  // Fails if a person whose system is Chinese reads English here, or is not told first what a wrong
  // answer costs: every computer joins again.
  it("in Chinese: what it costs first, and what goes on", async (t) => {
    const s = committingHere(t);
    const refused = contextFor(s.home, gone, false, "zh");
    await assert.rejects(
      hubAccept.run(refused.ctx, { values: { abandon: true } as never, positionals: [] }),
      /^Error: 放弃错了，每台电脑都要重新加入。.*才放弃。.*加上 --old-hub-gone。$/,
    );
    const a = contextFor(committingHere(t, "initialized").home, gone, false, "zh");
    await hubAccept.run(a.ctx, { values: { abandon: true } as never, positionals: [] });
    const [first, second] = (a.texts[0] ?? "").split("\n");
    assert.match(first ?? "", /^已放弃移交 P{22}（initialized）：/);
    assert.match(second ?? "", /^现在的中枢可能还.*最多 10 分钟.*消息先等着/);
  });

  // Fails if Enter alone gives the hand-over up (wrong, every computer joins again), or if a yes
  // does not.
  it("asked at a terminal: no, unless yes is said", async (t) => {
    for (const [typed, goes] of [
      ["\n", false],
      ["n\n", false],
      ["y\n", true],
    ] as const) {
      const s = committingHere(t);
      const a = contextFor(s.home, gone, true, "zh", typed);
      const all = { values: { abandon: true } as never, positionals: [] };
      assert.equal(await hubAccept.run(a.ctx, all), EXIT.ok);
      const said = a.err.join("");
      assert.match(said, /^放弃错了，每台电脑都要重新加入。.*\n.*要放弃吗？/);
      assert.equal(a.sent.length, goes ? 2 : 1, JSON.stringify(typed));
      assert.equal(existsSync(join(s.dir, "handover.json")), !goes, "what there is stays");
      if (!goes) assert.match(said, /batolin: 什么都没有变\n$/);
    }
  });

  // Fails if --abandon is taken with what only taking over uses, or --old-hub-gone without it.
  it("usage", async (t) => {
    const s = committingHere(t);
    const a = contextFor(s.home, gone);
    for (const values of [
      { abandon: true, listen: "192.0.2.7:7443" },
      { abandon: true, "same-user": true },
      { "old-hub-gone": true },
    ]) {
      await assert.rejects(
        hubAccept.run(a.ctx, { values: values as never, positionals: [] }),
        (e: unknown) => e instanceof UsageError,
        JSON.stringify(values),
      );
    }
    assert.deepEqual(a.sent, []);
  });
});
