// Waiting to be let in to a colleague's hub (5.11 "一段话加入"): the hub is a stand-in that answers
// what it is told to, the clock and the timers are the test's. What a real hub answers is tested
// end to end. Each test says what makes it fail.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  AdmissionWait,
  type Ask,
  type HubSide,
  JOIN_ASK_FILE,
} from "../src/cloud/admission-wait.ts";
import { certificateFingerprint, readCloudFile, writeCloudFile } from "../src/cloud/cloud-file.ts";
import type { OAuthReply } from "../src/cloud/token-client.ts";
import { noConfirmKeyYet } from "../src/confirm-key-none.ts";
import { deviceKey } from "../src/device-key.ts";
import {
  ADMISSION_MS,
  admitCheckCode,
  type Invitation,
  writeInvite,
} from "../src/protocol/admission.ts";
import { removeTree } from "./helpers.ts";

const der = Buffer.from("a certificate, for the sake of the test");
const pin = { certificate: der.toString("base64url"), fingerprint: certificateFingerprint(der) };
const NETWORK = Buffer.alloc(16, 7).toString("base64url");
const T0 = 1_800_000_000_000;
const HOUR = 3600_000;

const invitation = (o: Partial<Invitation> = {}): Invitation => ({
  id: Buffer.alloc(16, 1).toString("base64url"),
  origin: "https://192.168.1.5:7443",
  fingerprint: pin.fingerprint,
  from: "lin",
  name: "mick",
  line: "apps",
  prefix: "mick-",
  open: { match: ["lin-desk"], to: "mick-desk", wake: true },
  expires: T0 + 20 * HOUR,
  ...o,
});

const pending: OAuthReply = refused("authorization_pending");
function refused(error: string, batolinError: string | null = null): OAuthReply {
  const none = { description: null, serverTime: null, retryAfterS: null };
  return { kind: "error", status: 400, error, batolinError, ...none };
}
const gone: OAuthReply = { kind: "unreachable", reason: "no route" };

function rig(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bat-ask-")));
  t.after(() => removeTree(home));
  const key = deviceKey(home);
  let now = T0;
  const due: { at: number; fn: () => void }[] = [];
  const posts: { path: string; form: Record<string, string> }[] = [];
  const withdrawn: string[] = [];
  const logs: string[] = [];
  let seenPin = pin;
  /** No hub to be looked at: what the system says, and how long it takes. */
  let gone: { code: string; after: number } | null = null;
  let nD = 0;
  /** What the token endpoint answers next; the last one goes on. */
  let answers: OAuthReply[] = [pending];
  const lines = ["default"];
  const ok = (body: Record<string, unknown>): OAuthReply => ({
    ...{ kind: "ok", status: 200, body, serverTime: null },
  });
  let commit = "";
  let onToken = () => {};
  const nH = Buffer.alloc(32, 9).toString("base64url");
  const hub: HubSide = {
    look: async () => {
      if (gone === null) return seenPin;
      now += gone.after;
      throw Object.assign(new Error("connect"), { code: gone.code });
    },
    client: () => ({
      post: async (url, form) => {
        const { pathname } = new URL(url);
        posts.push({ path: pathname, form });
        if (pathname === "/lan/join/commit") {
          commit = form["commit"] as string;
          return ok({ join_id: `j${nD++}`, n_h: nH, network_id: NETWORK });
        }
        if (pathname === "/lan/join/reveal") {
          assert.notEqual(commit, "");
          const check = admitCheckCode({
            ...{ device: key.thumbprint, invite: posts.at(-2)?.form["invite"] as string },
            ...{ certificate: pin.fingerprint, nD: form["n_d"] as string, nH },
          });
          const codes = { device_code: `code${nD}`, user_code: "BCDF-GHJK", check_code: check };
          return ok({ ...codes, interval: 30, expires_in: 72_000 });
        }
        onToken();
        return answers.length > 1 ? (answers.shift() as OAuthReply) : (answers[0] as OAuthReply);
      },
    }),
    withdraw: async (o) => {
      withdrawn.push(o.token);
      return { kind: "withdrawn" };
    },
  };
  const lapsed: [Ask, boolean][] = [];
  const make = () =>
    new AdmissionWait({
      lapsed: (ask) => lapsed.push([ask, existsSync(join(home, JOIN_ASK_FILE))]),
      ...{ home, hub, lines: () => lines, now: () => now, log: (l) => logs.push(l) },
      on: { platform: "darwin", release: "25.6.0" },
      timers: {
        setTimeout: (fn, ms) => {
          const one = { at: now + ms, fn };
          due.push(one);
          return one;
        },
        clearTimeout: (h) => {
          const i = due.indexOf(h as (typeof due)[number]);
          if (i >= 0) due.splice(i, 1);
        },
      },
    });
  let wait = make();
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  return {
    ...{ home, key, lines, posts, withdrawn, logs, lapsed, settle },
    get wait() {
      return wait;
    },
    asks: () => posts.filter((p) => p.path === "/oauth/token").length,
    answer: (...a: OAuthReply[]) => {
      answers = a;
    },
    /** Run as the hub is asked for the token. */
    onToken: (fn: () => void) => {
      onToken = fn;
    },
    gone: (g: typeof gone) => {
      gone = g;
    },
    sees: (p: typeof pin) => {
      seenPin = p;
    },
    /** The clock goes on, each timer that comes due run in its turn. */
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        due.sort((a, b) => a.at - b.at);
        const next = due[0];
        if (next === undefined || next.at > end) break;
        due.shift();
        now = Math.max(now, next.at);
        next.fn();
        await settle();
      }
      now = end;
    },
    /** The computer asleep: the clock went on, and what was due is run once, late. */
    async sleep(ms: number) {
      now += ms;
      for (const one of due.splice(0)) one.fn();
      await settle();
    },
    /** batolin stopped, and started again. */
    async restart() {
      wait.close();
      due.length = 0;
      wait = make();
      wait.start();
      await this.pass(0);
    },
    agree: (i = invitation(), seat = true) =>
      wait.agree(writeInvite(i), {
        ...{ seat, session: seat ? "claude s1" : null, deviceName: "bogon" },
      }),
    admitted: (o: Record<string, unknown> = {}, now_: Record<string, unknown> = {}) => {
      const { name, line, prefix, open } = invitation();
      return ok({
        ...{ access_token: "t1", token_type: "DPoP", expires_in: 900, device_id: key.thumbprint },
        ...{ account: "lan:mick", network_id: NETWORK, epoch: 3, fingerprint: pin.fingerprint },
        admitted: { name, line, prefix, open, devices: 1, ...now_ },
        ...o,
      });
    },
  };
}

describe("asking with an invitation", () => {
  // Fails if the invitation's number is not sent, a confirm key is, or the check code shown is not
  // the one computed here; or if the request is not kept, or for others to read.
  it("asked once the person agreed, and kept", async (t) => {
    const r = rig(t);
    const ask = await r.agree();
    assert.equal(ask.state, "waiting");
    assert.equal(ask.seat, true);
    assert.match(ask.checkCode, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    const { form } = r.posts[0] as { form: Record<string, string> };
    assert.equal(form["invite"], invitation().id);
    assert.equal("confirm_jwk" in form, false);
    assert.equal(statSync(join(r.home, JOIN_ASK_FILE)).mode & 0o777, 0o600);
    assert.equal(readCloudFile(r.home).kind, "absent");
  });

  // Fails if anything is sent to a hub that is not the invitation's.
  it("another hub at the address: nothing is sent", async (t) => {
    const r = rig(t);
    const other = Buffer.from("another certificate");
    r.sees({
      certificate: other.toString("base64url"),
      fingerprint: certificateFingerprint(other),
    });
    await assert.rejects(r.agree(), { code: "hub_changed" });
    assert.deepEqual(r.posts, []);
    assert.equal(r.wait.current(), null);
  });

  // Fails if the same invitation again makes another request (the check code would change), or
  // what the person now says of the session is not taken.
  it("the same again: as it is, the same check code", async (t) => {
    const r = rig(t);
    const first = await r.agree();
    const again = await r.agree(invitation(), false);
    assert.equal(again.checkCode, first.checkCode);
    assert.equal(again.seat, false);
    assert.equal(r.posts.length, 2);
  });

  // Fails if one waited for is dropped before the other hub took the request, or the person is not
  // told which check code is no longer good.
  it("another invitation takes the place only once it is asked with", async (t) => {
    const r = rig(t);
    const first = await r.agree();
    const next = invitation({ id: Buffer.alloc(16, 2).toString("base64url") });
    const other = Buffer.from("another certificate");
    r.sees({
      certificate: other.toString("base64url"),
      fingerprint: certificateFingerprint(other),
    });
    await assert.rejects(r.agree(next));
    assert.equal(r.wait.current()?.checkCode, first.checkCode);
    r.sees(pin);
    const second = await r.agree(next);
    assert.equal(second.invitation.id, next.id);
    assert.equal(second.before, first.checkCode);
  });

  // Fails if a computer that is on a hub already asks another.
  it("a computer that has joined a hub does not ask", async (t) => {
    const r = rig(t);
    writeCloudFile(r.home, {
      ...{ origin: "https://192.168.1.9:7443", device_id: r.key.thumbprint, device_name: "bogon" },
      ...{ mode: "lan", ...pin, network_id: NETWORK, epoch: 1 },
    });
    await assert.rejects(r.agree(), { code: "not_allowed" });
    assert.deepEqual(r.posts, []);
  });
});

describe("waiting", () => {
  // Fails if it is asked about more often than every 30 seconds, or not again after the hub was
  // away; or a computer that slept, or batolin started again, does not go on.
  it("every 30 seconds, through sleep, a silent hub and a restart", async (t) => {
    const r = rig(t);
    const { checkCode } = await r.agree();
    await r.pass(5 * 60_000);
    assert.equal(r.asks(), 10);
    r.answer(gone, gone, pending);
    await r.pass(60_000);
    assert.deepEqual([r.wait.current()?.state, r.wait.current()?.away], ["waiting", true]);
    await r.pass(30_000);
    assert.deepEqual([r.wait.current()?.state, r.wait.current()?.away], ["waiting", undefined]);
    await r.sleep(8 * HOUR);
    assert.equal(r.asks(), 14);
    await r.restart();
    assert.equal(r.asks(), 15);
    assert.equal(r.wait.current()?.checkCode, checkCode);
    r.answer(r.admitted());
    await r.pass(30_000);
    assert.equal(r.wait.current()?.state, "admitted");
  });

  // Fails if cloud.json is not this hub's, or it is not noted that no confirm key was set; or if the
  // hub is asked again after.
  it("let in as agreed: joined, without asking", async (t) => {
    const r = rig(t);
    await r.agree();
    r.answer(pending, r.admitted());
    await r.pass(60_000);
    const cloud = readCloudFile(r.home);
    assert.equal(cloud.kind, "present");
    assert.deepEqual(cloud.kind === "present" && cloud.file, {
      ...{ origin: "https://192.168.1.5:7443", device_id: r.key.thumbprint, device_name: "bogon" },
      ...{ mode: "lan", ...pin, network_id: NETWORK, epoch: 3 },
    });
    assert.equal(noConfirmKeyYet(r.home, r.key.thumbprint), true);
    await r.pass(HOUR);
    assert.equal(r.asks(), 2);
    // Kept for the session to see; not for ever.
    assert.equal(r.wait.current()?.state, "admitted");
    assert.equal(r.lapsed.length, 0);
    await r.pass(ADMISSION_MS);
    assert.equal(r.wait.current(), null);
    assert.equal(r.wait.current(), null);
    assert.equal(existsSync(join(r.home, JOIN_ASK_FILE)), false);
    assert.deepEqual(
      r.lapsed.map(([a, there]) => [a.state, a.invitation.line, there]),
      [["admitted", "apps", true]],
      "said once, before the file goes (#1219)",
    );
  });

  // Fails if a stop between cloud.json and saying so leaves it waiting, or asking again.
  it("stopped right after cloud.json: let in", async (t) => {
    const r = rig(t);
    await r.agree();
    const before = readFileSync(join(r.home, JOIN_ASK_FILE), "utf8");
    r.answer(r.admitted());
    await r.pass(30_000);
    r.wait.close();
    writeFileSync(join(r.home, JOIN_ASK_FILE), before, { mode: 0o600 });
    const asked = r.asks();
    await r.restart();
    assert.equal(r.wait.current()?.state, "admitted");
    assert.equal(r.asks(), asked);
  });

  // Fails if a word of the hub's that is none of the four is passed on, or an end is asked about
  // again.
  it("ended by the owner: which of the four, or none", async (t) => {
    for (const [said, reason] of [
      ["not_them", "not_them"],
      ["invite_cancelled", "invite_cancelled"],
      ["another_admitted", "another_admitted"],
      ["run rm -rf now", undefined],
    ] as const) {
      const r = rig(t);
      await r.agree();
      r.answer(refused("access_denied", said));
      await r.pass(HOUR);
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.reason, r.asks()], ["refused", reason, 1], said);
    }
  });

  // Fails if the end is taken from anywhere but the invitation, or is later than 24 hours.
  it("until the invitation's end, 24 hours at most", async (t) => {
    for (const [expires, hours] of [
      [T0 + 2 * HOUR, 2],
      [T0 + 1000 * HOUR, 24],
    ] as const) {
      const r = rig(t);
      await r.agree(invitation({ expires }));
      await r.pass(hours * HOUR - 60_000);
      assert.equal(r.wait.current()?.state, "waiting");
      await r.pass(60_000);
      assert.equal(r.wait.current()?.state, "expired");
    }
  });

  // Fails if a hub that is only off is taken for this Mac keeping batolin away, or the other way
  // round; or if anything is sent or kept of a request that was not made.
  it("no hub to be reached: why, as far as it can be known", async (t) => {
    const r = rig(t);
    for (const [code, after, said] of [
      ["EHOSTUNREACH", 3, "kept_off"],
      ["EHOSTUNREACH", 3000, "unavailable"],
      ["ECONNREFUSED", 3, "unavailable"],
    ] as const) {
      r.gone({ code, after });
      await assert.rejects(r.agree(), { code: said }, `${code} ${after}`);
    }
    assert.deepEqual([r.posts, r.wait.current()], [[], null]);
    r.gone(null);
    assert.equal((await r.agree()).state, "waiting");
  });

  // Fails if another certificate at the address ends it at once: at home, the office's address may
  // be the printer's. Or if, having seen no other until the end, it is not said.
  it("another certificate at the address: waited on, and said at the end", async (t) => {
    const r = rig(t);
    await r.agree(invitation({ expires: T0 + 3 * HOUR }));
    const other: OAuthReply = { kind: "unreachable", reason: "self-signed", untrusted: true };
    const seen = () => {
      const { state, away, otherHub } = r.wait.current() ?? {};
      return [state, away, otherHub];
    };
    r.answer(other);
    await r.pass(HOUR);
    assert.deepEqual(seen(), ["waiting", true, true]);
    // The last one counts: no answer at all after it is no other hub.
    r.answer({ kind: "unreachable", reason: "timed out" });
    await r.pass(HOUR / 2);
    assert.deepEqual(seen(), ["waiting", true, undefined]);
    r.answer(pending);
    await r.pass(HOUR / 2);
    assert.deepEqual(seen(), ["waiting", undefined, undefined]);
    r.answer(other);
    await r.pass(HOUR);
    const ask = r.wait.current();
    assert.deepEqual([ask?.state, ask?.reason], ["refused", "hub_changed"]);
  });
});

describe("let in otherwise than agreed", () => {
  // Fails if any of what the person saw may be another without their being asked, or the hub not
  // saying it is taken for the same.
  it("each difference is asked about, and nothing joined meanwhile", async (t) => {
    const { open } = invitation();
    for (const [what, now, differs] of [
      ["name", { admitted: { ...one(), name: "mike" }, account: "lan:mike" }, ["name"]],
      ["line", { admitted: { ...one(), line: "other" } }, ["line"]],
      ["open", { admitted: { ...one(), open: { ...open, match: ["lin"] } } }, ["open"]],
      ["devices", { admitted: { ...one(), devices: 2 } }, ["devices"]],
    ] as const) {
      const r = rig(t);
      await r.agree();
      r.answer(r.admitted(now));
      await r.pass(30_000);
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.differs], ["differs", differs], what);
      assert.equal(readCloudFile(r.home).kind, "absent", what);
      assert.deepEqual(r.withdrawn, [], what);
    }
  });

  // Fails if the person is asked to agree to what cannot be shown them, or this computer stays on the
  // hub that let it in: the token is had by then.
  it("not said what it was let in to: off the hub again", async (t) => {
    for (const now of [
      { admitted: undefined },
      { account: "lan:eve" },
      { admitted: { line: "x" } },
    ]) {
      const r = rig(t);
      await r.agree();
      r.answer(r.admitted(now));
      await r.pass(30_000);
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.reason], ["refused", "unclear"]);
      assert.deepEqual(r.withdrawn, ["t1"]);
      assert.equal(readCloudFile(r.home).kind, "absent");
    }
  });

  // Fails if a line of this computer's own gives way to one of the hub's: named so by the owner, or
  // made here while it was waited for or before the yes.
  it("a line of that name is here: not joined, off the hub again", async (t) => {
    const here = (r: ReturnType<typeof rig>, line: string) => {
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.reason, ask?.now?.line], ["refused", "line_here", line]);
      assert.deepEqual(r.withdrawn, ["t1"]);
      assert.equal(readCloudFile(r.home).kind, "absent");
    };
    const named = rig(t);
    await named.agree();
    named.answer(named.admitted({}, { line: "default" }));
    await named.pass(30_000);
    here(named, "default");
    const meanwhile = rig(t);
    await meanwhile.agree();
    meanwhile.lines.push("apps");
    meanwhile.answer(meanwhile.admitted());
    await meanwhile.pass(30_000);
    here(meanwhile, "apps");
    const late = rig(t);
    await late.agree();
    late.answer(late.admitted({}, { line: "other" }));
    await late.pass(30_000);
    late.lines.push("other");
    await late.wait.answer(true);
    here(late, "other");
  });

  // Fails if yes does not join, or no leaves the computer on the hub; also after a restart, when
  // the token is no longer there.
  it("yes joins; no goes off the hub again; the same after a restart", async (t) => {
    for (const restarted of [false, true]) {
      for (const yes of [true, false]) {
        const r = rig(t);
        await r.agree();
        r.answer(r.admitted({}, { line: "other" }));
        await r.pass(30_000);
        if (restarted) {
          r.answer(gone);
          await r.restart();
          r.answer(r.admitted({}, { line: "other" }));
        }
        const ask = await r.wait.answer(yes);
        const why = `${restarted} ${yes}`;
        assert.equal(ask?.state, yes ? "admitted" : "declined", why);
        assert.equal(readCloudFile(r.home).kind, yes ? "present" : "absent", why);
        assert.deepEqual(r.withdrawn, yes ? [] : ["t1"], why);
      }
    }
  });

  // Fails if, after a restart, the session is given its seat a second time, or as if it were in the
  // process it was in when that is not known; or a file that says something else is used.
  it("the session that was chosen: kept with what became of its seat", async (t) => {
    const r = rig(t);
    const process = { pid: 42, start: 1000 };
    const said = { seat: true, session: "claude-code s1", deviceName: "bogon" };
    const invite = writeInvite(invitation());
    await r.wait.agree(invite, { ...said, process, sure: true });
    assert.deepEqual([r.wait.current()?.process, r.wait.current()?.sure], [process, true]);
    // Answered again, of another process: what was known of the first is not of this one.
    await r.wait.agree(invite, said);
    assert.deepEqual([r.wait.current()?.process, r.wait.current()?.sure], [undefined, undefined]);
    await r.wait.agree(invite, { ...said, process });
    r.wait.seated({ how: "not" });
    assert.equal(r.wait.current()?.desk, undefined);
    r.answer(r.admitted());
    await r.pass(30_000);
    const desk = { how: "seated", seat: "mick-desk", session: null, wakes: true } as const;
    r.wait.seated(desk);
    await r.restart();
    assert.deepEqual([r.wait.current()?.process, r.wait.current()?.desk], [process, desk]);
    const file = join(r.home, JOIN_ASK_FILE);
    const kept = JSON.parse(readFileSync(file, "utf8"));
    for (const wrong of [
      { process: { pid: "42", start: 1000 } },
      { process: { pid: 42 } },
      { sure: "yes" },
      { desk: { how: "seated", seat: "Not A Seat", session: null, wakes: true } },
      { desk: { how: "else" } },
      { desk: null },
    ]) {
      writeFileSync(file, JSON.stringify({ ...kept, ...wrong }));
      await r.restart();
      assert.equal(r.wait.current(), null, JSON.stringify(wrong));
    }
  });

  // Fails if it was changed again meanwhile, and a yes to the earlier one counts for it.
  it("yes counts for what was shown only", async (t) => {
    const r = rig(t);
    await r.agree();
    r.answer(r.admitted({}, { line: "other" }));
    await r.pass(30_000);
    r.answer(gone);
    await r.restart();
    r.answer(r.admitted({}, { line: "third" }));
    const ask = await r.wait.answer(true);
    assert.deepEqual([ask?.state, ask?.now?.line], ["differs", "third"]);
    assert.equal(readCloudFile(r.home).kind, "absent");
  });

  // Fails if nobody answers and the computer stays on the hub.
  it("not answered until the end: off the hub again", async (t) => {
    const r = rig(t);
    await r.agree();
    r.answer(r.admitted({}, { devices: 3 }));
    await r.pass(20 * HOUR);
    assert.equal(r.wait.current()?.state, "expired");
    assert.deepEqual(r.withdrawn, ["t1"]);
  });

  // Fails if a hub that names another certificate or network than it was asked by is joined, or
  // put to the person as something to agree to.
  it("another hub by its own words: off it at once", async (t) => {
    for (const other of [{ fingerprint: "x" }, { network_id: "x" }, { epoch: 0 }, { account: 1 }]) {
      const r = rig(t);
      await r.agree();
      r.answer(r.admitted(other));
      await r.pass(30_000);
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.reason], ["refused", "hub_changed"]);
      assert.deepEqual(r.withdrawn, ["t1"]);
      assert.equal(readCloudFile(r.home).kind, "absent");
    }
  });
});

const one = () => {
  const { name, line, prefix, open } = invitation();
  return { name, line, prefix, open, devices: 1 };
};

describe("at the same time", () => {
  // Fails if two clicks ask the hub twice: it has three places, and the second one's check code
  // would take the place of the one the person reads out.
  it("two clicks are one request", async (t) => {
    const r = rig(t);
    const [a, b] = await Promise.all([r.agree(), r.agree()]);
    assert.equal(r.posts.filter((p) => p.path === "/lan/join/commit").length, 1);
    assert.equal(a.checkCode, b.checkCode);
  });

  // Fails if a hub joined with a pairing code, while this one was being asked, is written over; or
  // this computer stays on the hub that let it in; or why it ended is not said.
  it("another hub joined meanwhile: that one stays", async (t) => {
    const elsewhere = Buffer.alloc(16, 8).toString("base64url");
    const joinOther = (r: ReturnType<typeof rig>) =>
      writeCloudFile(r.home, {
        ...{ origin: "https://192.168.1.9:7443", device_id: r.key.thumbprint, device_name: "mine" },
        ...{ mode: "lan", ...pin, network_id: elsewhere, epoch: 1 },
      });
    const onOther = (r: ReturnType<typeof rig>, why: string) => {
      const cloud = readCloudFile(r.home);
      assert.equal(cloud.kind === "present" && cloud.file.network_id, elsewhere, why);
      const ask = r.wait.current();
      assert.deepEqual([ask?.state, ask?.reason], ["refused", "other_hub"], why);
    };
    const during = rig(t);
    await during.agree();
    during.answer(during.admitted());
    during.onToken(() => joinOther(during));
    await during.pass(30_000);
    onOther(during, "while the token was asked for");
    assert.deepEqual(during.withdrawn, ["t1"]);
    // Let in with a difference, and the person says yes after they joined the other.
    const late = rig(t);
    await late.agree();
    late.answer(late.admitted({}, { line: "other" }));
    await late.pass(30_000);
    joinOther(late);
    await late.wait.answer(true);
    onOther(late, "before the yes");
    assert.deepEqual(late.withdrawn, ["t1"]);
  });

  // Fails if a request goes on, or comes back, once its file was taken away with the device's key.
  it("the file taken away: given up", async (t) => {
    const r = rig(t);
    await r.agree();
    rmSync(join(r.home, JOIN_ASK_FILE));
    r.answer(r.admitted());
    await r.pass(HOUR);
    assert.deepEqual([r.wait.current(), r.asks()], [null, 0]);
    const late = rig(t);
    await late.agree();
    late.answer(late.admitted());
    late.onToken(() => rmSync(join(late.home, JOIN_ASK_FILE)));
    await late.pass(HOUR);
    assert.equal(late.wait.current(), null);
    assert.equal(readCloudFile(late.home).kind, "absent");
    assert.deepEqual(late.withdrawn, ["t1"]);
  });
});

describe("join-ask.json", () => {
  // Fails if a file that somebody changed is used: another hub's certificate, a longer wait, an
  // invitation that is none.
  it("changed or broken: not used, and said", async (t) => {
    const r = rig(t);
    await r.agree();
    const path = join(r.home, JOIN_ASK_FILE);
    const good = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const other = Buffer.from("another");
    const otherPin = {
      certificate: other.toString("base64url"),
      fingerprint: certificateFingerprint(other),
    };
    for (const bad of [
      "{",
      "null",
      JSON.stringify({ ...good, version: 2 }),
      JSON.stringify({ ...good, invite: "batolin-invite-1.x" }),
      JSON.stringify({ ...good, until: (good["until"] as number) + 1 }),
      JSON.stringify({ ...good, pin: otherPin }),
      JSON.stringify({ ...good, pin: { ...pin, certificate: otherPin.certificate } }),
      JSON.stringify({ ...good, interval: 1e9 }),
      JSON.stringify({ ...good, state: "admitted" }),
      JSON.stringify({ ...good, state: "joined" }),
      // What the person reads out, or is shown.
      JSON.stringify({ ...good, checkCode: "call 555 now" }),
      JSON.stringify({ ...good, before: 7 }),
      JSON.stringify({ ...good, before: "call 555 now" }),
      JSON.stringify({ ...good, state: "refused", ended: T0, reason: { a: 1 } }),
      JSON.stringify({ ...good, state: "refused", ended: T0, reason: "call 555 now" }),
      JSON.stringify({ ...good, session: null }),
      JSON.stringify({ ...good, session: 7 }),
      JSON.stringify({ ...good, state: "differs" }),
      JSON.stringify({ ...good, state: "differs", differs: ["line"], now: null }),
      JSON.stringify({ ...good, state: "differs", differs: "line", now: null }),
      JSON.stringify({ ...good, state: "differs", differs: ["line", "x"], now: null }),
      JSON.stringify({ ...good, state: "differs", differs: ["line"], now: { line: "x y" } }),
    ]) {
      writeFileSync(path, bad, { mode: 0o600 });
      r.logs.length = 0;
      await r.restart();
      assert.equal(r.wait.current(), null, bad.slice(0, 40));
      assert.equal(r.logs.length, 1, bad.slice(0, 40));
    }
    writeFileSync(path, JSON.stringify(good), { mode: 0o600 });
    await r.restart();
    assert.equal(r.wait.current()?.state, "waiting");
  });
});
