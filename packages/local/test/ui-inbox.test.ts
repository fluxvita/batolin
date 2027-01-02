import assert from "node:assert/strict";
import { createHash, randomBytes, verify } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { wideningLines } from "../src/cli/confirm-page.ts";
import { RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey, publicKeyOf, WrongPassphraseError } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { confirmationPreimage } from "../src/hub/lan/confirm-preimage.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { contentHash, PRESENCE, UiInbox } from "../src/ui/inbox.ts";
import {
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  FAILURE_HINT,
  Presence,
  QUEUE_MAX,
} from "../src/ui/presence.ts";
import { assertNotRoot, LAN_PIN, Sandbox } from "./helpers.ts";

assertNotRoot();

// batolin ui's decision inbox (4.13, 5.11 "人在场"; decision record 0034): what is signed is the
// content shown (hashed here, checked again before signing: content_changed otherwise), with the
// passphrase of this device's confirm key as the proof; on a LAN hub only.

const NETWORK = Buffer.alloc(16, 0x2d).toString("base64url");
const PASS = "correct horse battery staple";
const ID = "P".repeat(22);

function contentOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    origin: `lan:${NETWORK}`,
    proposal_id: ID,
    kind: "device.revoke",
    params: { device_name: "laptop", device: "D".repeat(43) },
    initiator: { user: "lan:joseph", device_name: "box", device: "E".repeat(43) },
    exp: 1_800_000_900,
    created: 1_800_000_000,
    ...over,
  };
}

/**
 * A UiInbox against a fake hub behind cloud.control: proposal.confirm and proposal.reject checked
 * as the hub checks them (the signature over the content's JCS hash, the network id, the nonce).
 */
function rig(
  t: TestContext,
  o: {
    /** cloud.json: a LAN hub's (by default), a cloud deployment's, or none. */
    cloud?: "lan" | "cloud" | "none";
    content?: () => Record<string, unknown>;
    joins?: Record<string, unknown>[];
    /** proposal.list's kind (device.revoke by default). */
    listedKind?: string;
    /** The proposals listed ([ID] by default); each has `content` with its own id. */
    listed?: string[];
    /** The one whose content the hub never gives. */
    silent?: string;
    noKey?: boolean;
    /** The addresses of en0 (192.168.1.20 by default). */
    addresses?: string[];
    /** local.status's configured_accounts ([] by default: no host attached); "fails": it throws. */
    accounts?: unknown;
    /** hub.accept check's under_way. */
    underWay?: unknown;
    busy?: string;
    /** The connection to the hub gone until device.connect is asked. */
    down?: boolean;
    /** The state proposal.confirm answers (confirmed by default). */
    state?: string;
  } = {},
) {
  const sb = new Sandbox(t);
  const jwk = o.noKey === true ? null : createConfirmKey(sb.home, PASS);
  if ((o.cloud ?? "lan") === "lan") {
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
      network_id: NETWORK,
    });
  } else if (o.cloud === "cloud") {
    writeCloudFile(sb.home, {
      origin: "https://cloud.example",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      mode: "cloud",
    });
  }
  // A clock of its own: the waits after wrong passphrases are recorded, not waited.
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const said: string[] = [];
  const presence = new Presence({
    say: (line) => said.push(line),
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });
  const ops: { op: string; params: Record<string, unknown> }[] = [];
  const local: { op: string; params: Record<string, unknown> }[] = [];
  const probed: string[] = [];
  const isDown = () => o.down === true && !local.some((l) => l.op === "device.connect");
  const content = o.content ?? (() => contentOf());
  const titles = new Map<string, string>();
  const inboxFor = (session: string) =>
    new UiInbox({
      home: sb.home,
      presence,
      titles,
      session,
      interfaces: () => ({
        en0: (o.addresses ?? ["192.168.1.20"]).map((address) => ({
          address,
          netmask: "255.255.255.0",
          family: "IPv4" as const,
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: `${address}/24`,
        })),
      }),
      probe: async (address, port) => {
        probed.push(`${address}:${port}`);
        return o.busy ?? null;
      },
      local: async (op, params) => {
        local.push({ op, params });
        if (op === "local.status") {
          if (o.accounts === "fails") throw new RequestError({ code: "internal", message: "x" });
          const cloud = { state: isDown() ? "offline" : "connected" };
          return { configured_accounts: o.accounts ?? [], cloud };
        }
        if (op === "device.connect") return {};
        if (params["check"] === true) return { under_way: o.underWay ?? null };
        return { address: "192.168.1.20:7443", fingerprint: "F", epoch: 2, pid: 99 };
      },
      control: async (op, params = {}) => {
        if (isDown()) throw new RequestError({ code: "offline", message: "gone", sent: false });
        ops.push({ op, params });
        if (op === "proposal.list") {
          return (o.listed ?? [ID]).map((proposal_id) => ({
            proposal_id,
            kind: o.listedKind ?? "device.revoke",
            created: 1,
            expires_at: 2,
            may_confirm: true,
          })) as unknown as Record<string, unknown>;
        }
        if (op === "proposal.show") {
          const { proposal_id } = params;
          if (o.silent !== undefined && proposal_id === o.silent) return new Promise(() => {});
          const its = o.listed === undefined ? {} : { proposal_id };
          return { state: "pending", content: { ...content(), ...its } };
        }
        if (op === "proposal.challenge") return { nonce: randomBytes(32).toString("base64url") };
        if (op === "join.list") {
          return (o.joins ?? [
            { index: 4, device_name: "phone", address: "10.0.0.9", created: "t", rejoin: false },
          ]) as unknown as Record<string, unknown>;
        }
        if (op === "join.claim") return { proposal_id: "Q".repeat(22) };
        if (op === "join.reject") return {};
        const kind = op === "proposal.reject" ? "reject" : "confirm";
        const hash = createHash("sha256").update(canonicalize(content())).digest();
        if (jwk === null) throw new Error("no confirm key to check against");
        const ok = verify(
          "sha256",
          confirmationPreimage(kind, NETWORK, hash, params["nonce"] as string),
          { key: publicKeyOf(jwk), dsaEncoding: "ieee-p1363" },
          Buffer.from(params["signature"] as string, "base64url"),
        );
        if (!ok) throw new RequestError({ code: "bad_credential", message: "the signature" });
        return { state: kind === "reject" ? "rejected" : (o.state ?? "confirmed") };
      },
    });
  return {
    inbox: inboxFor("session-a"),
    inboxFor,
    titles,
    ops,
    sleeps,
    said,
    presence,
    home: sb.home,
    local,
    probed,
    device: deviceKey(sb.home).thumbprint,
  };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string }) => e.code,
  );

/** The error's code and message, or null when it succeeded. */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string; message?: string }) => ({ code: e.code, message: String(e.message) }),
  );

const passphrase = { kind: "passphrase", passphrase: PASS };

describe("the decision inbox (4.13)", () => {
  // Fails if somebody who asked with an invitation (0063) can be let in from the page, which asks
  // nobody to compare their check code; or is not told from a computer of one's own to approve.
  it("somebody asking with an invitation: listed as such, and not let in here", async (t) => {
    const content = { ...contentOf(), kind: "user.admit", params: { name: "bob", open: {} } };
    const admission = { id: "i", name: "bob", line: "team" };
    const own = { index: 4, device_name: "phone", address: "10.0.0.9", created: "t" };
    const r = rig(t, { content: () => content, joins: [{ ...own, index: 5, admission }, own] });
    const listed = (await r.inbox.request("joins.list", {})) as Record<string, unknown>[];
    assert.deepEqual(
      listed.map((j) => [j["index"], j["admission"]]),
      [
        [5, { name: "bob", line: "team" }],
        [4, undefined],
      ],
    );
    assert.equal(await code(r.inbox.request("join.claim", { index: 5 })), "not_allowed");
    assert.ok(!r.ops.some((x) => x.op === "join.claim"));
    const given = {
      ...{ proposal_id: ID, content_sha256: contentHash(content), proof: passphrase },
    };
    const refused = await failure(r.inbox.request("proposal.confirm", given));
    assert.equal(refused?.code, "not_allowed");
    assert.match(String(refused?.message), /batolin invite admit/);
    assert.ok(!r.ops.some((x) => x.op === "proposal.challenge"), "nothing signed");
    assert.deepEqual(await r.inbox.request("proposal.reject", given), { state: "rejected" });
  });

  // Fails if the page can have a proposal signed that this version cannot say what it does.
  it("a kind it does not know: shown, never signed; rejected as ever", async (t) => {
    const content = { ...contentOf(), kind: "line.paint", params: { colour: "blue" } };
    const r = rig(t, { content: () => content });
    const shown = (await r.inbox.request("proposal.show", { proposal_id: ID })) as {
      page: { title: string };
    };
    assert.match(shown.page.title, /does not know \(line\.paint\)/);
    const given = { proposal_id: ID, content_sha256: contentHash(content), proof: passphrase };
    const refused = await failure(r.inbox.request("proposal.confirm", given));
    assert.equal(refused?.code, "not_allowed");
    assert.match(String(refused?.message), /nothing was signed.*Upgrade/);
    assert.ok(!r.ops.some((x) => x.op === "proposal.challenge"), "nothing signed");
    assert.deepEqual(await r.inbox.request("proposal.reject", given), { state: "rejected" });
  });

  // Fails if proposal.show does not give the content's hash computed here (JCS), the page from the
  // content, or may_confirm from proposal.list.
  it("proposal.show: the hash computed here, the page, may_confirm", async (t) => {
    const { inbox } = rig(t);
    const shown = (await inbox.request("proposal.show", { proposal_id: ID })) as Record<
      string,
      unknown
    >;
    assert.equal(shown["content_sha256"], contentHash(contentOf()));
    assert.equal(
      shown["content_sha256"],
      createHash("sha256").update(canonicalize(contentOf())).digest("base64url"),
    );
    assert.equal(shown["may_confirm"], true);
    const page = shown["page"] as { title: string; widens: string[]; lines: string[] };
    assert.equal(page.title, 'Revoke the computer "laptop": it cannot connect any more');
    assert.ok(page.lines.some((l) => l.includes("laptop")));
    assert.ok(!page.lines.includes(page.title), "said once");
    assert.deepEqual(page.widens, []);
  });

  // Fails if the page's list has a proposal by its id and kind alone, asks the hub for a content it
  // has had, keeps what is not listed any more, or gives none of the list when one is not to be had.
  it("proposals.list: what each does; by its kind where that is not to be had", async (t) => {
    let content: Record<string, unknown> = { ...contentOf(), proposal_id: "Z".repeat(22) };
    const { inbox, ops, titles } = rig(t, { content: () => content });
    const list = async () => {
      const [p] = (await inbox.request("proposals.list", {})) as Record<string, unknown>[];
      return [p?.["proposal_id"], p?.["kind"], p?.["title"]];
    };
    const asked = () => ops.filter((x) => x.op === "proposal.show").length;
    titles.set("Y".repeat(22), "of one decided since");
    assert.deepEqual(await list(), [ID, "device.revoke", undefined], "another's content");
    content = contentOf();
    const revoke = 'Revoke the computer "laptop": it cannot connect any more';
    assert.deepEqual(await list(), [ID, "device.revoke", revoke]);
    assert.deepEqual(await list(), [ID, "device.revoke", revoke]);
    assert.equal(asked(), 2);
    assert.deepEqual([...titles], [[ID, revoke]]);
  });

  // Fails if a hub that never gives one content keeps the whole list from the page, so that nobody
  // can so much as reject what is in it; or if every one of many is asked for at once.
  it("proposals.list: there without one the hub is silent of; no more than 20 asked for", async (t) => {
    const listed = Array.from({ length: 25 }, (_, i) => String.fromCharCode(97 + i).repeat(22));
    const { inbox, ops } = rig(t, { listed, silent: listed[3] as string });
    let late: NodeJS.Timeout | undefined;
    const over = new Promise<"no list">((done) => {
      late = setTimeout(() => done("no list"), 10_000);
    });
    const list = async () => {
      const got = await Promise.race([inbox.request("proposals.list", {}), over]);
      assert.notEqual(got, "no list");
      return (got as { proposal_id: string; title?: string }[]).map((p) => p.title !== undefined);
    };
    assert.deepEqual(
      await list(),
      listed.map((_, i) => i < 20 && i !== 3),
    );
    assert.equal(ops.filter((x) => x.op === "proposal.show").length, 20);
    // The others by and by.
    assert.deepEqual(
      await list(),
      listed.map((_, i) => i !== 3),
    );
    clearTimeout(late);
  });

  // Fails if the page is not told whether a hand-over's target is this device (hub.accept is the
  // way then, 5.11), or is told anything for another kind.
  it("proposal.show: target_here, for a hand-over of the hub only", async (t) => {
    let content = contentOf();
    const { inbox, device } = rig(t, { content: () => content });
    const here = async () => {
      const shown = await inbox.request("proposal.show", { proposal_id: ID });
      return (shown as Record<string, unknown>)["target_here"];
    };
    assert.equal(await here(), null);
    content = contentOf({ kind: "hub.handover", params: { device, device_name: "box" } });
    assert.equal(await here(), true);
    content = contentOf({ kind: "hub.handover", params: { device: "Z".repeat(43) } });
    assert.equal(await here(), false);
    // A device.revoke names a device too: not a hand-over.
    content = contentOf({ params: { device, device_name: "box" } });
    assert.equal(await here(), null);
  });

  // Fails if the page is not told whether a device.approve proposal is a rejoin of an existing
  // computer (5.11) vs a new computer joining, or is told a boolean for any other proposal kind.
  it("proposal.show: rejoin, for device.approve only", async (t) => {
    let content = contentOf();
    const { inbox } = rig(t, { content: () => content });
    const rejoin = async () => {
      const shown = await inbox.request("proposal.show", { proposal_id: ID });
      return (shown as Record<string, unknown>)["rejoin"];
    };
    assert.equal(await rejoin(), null, "device.revoke is not device.approve");
    content = contentOf({
      kind: "device.approve",
      params: { device_name: "laptop", device: "D".repeat(43) },
    });
    assert.equal(await rejoin(), false, "new computer joining (no rejoin param)");
    content = contentOf({
      kind: "device.approve",
      params: { device_name: "laptop", device: "D".repeat(43), rejoin: false },
    });
    assert.equal(await rejoin(), false, "explicit rejoin: false");
    content = contentOf({
      kind: "device.approve",
      params: {
        device_name: "laptop",
        device: "D".repeat(43),
        rejoin: true,
        account: "lan:joseph",
      },
    });
    assert.equal(await rejoin(), true, "rejoin of an existing computer");
    content = contentOf({
      kind: "device.rejoin",
      params: { device_name: "laptop", device: "D".repeat(43), account: "lan:joseph" },
    });
    assert.equal(await rejoin(), null, "device.rejoin marks a computer; not device.approve");
    content = contentOf({
      kind: "device.revoke",
      params: { device_name: "laptop", device: "D".repeat(43), rejoin: true },
    });
    assert.equal(await rejoin(), null, "non-device.approve ignores params.rejoin");
  });

  // Fails if a line.rules proposal's changes that may give more than before are not given apart
  // (widens), or are repeated among the other lines.
  it("proposal.show: the widening changes apart", async (t) => {
    const rules = contentOf({
      kind: "line.rules",
      params: {
        line: "team",
        previous: JSON.stringify({ version: 1 }),
        rules: JSON.stringify({ version: 1, sources: { gh: { publish: ["t.gh.>"] } } }),
      },
    });
    const { inbox } = rig(t, { content: () => rules });
    const page = (
      (await inbox.request("proposal.show", { proposal_id: ID })) as {
        page: { widens: string[]; lines: string[] };
      }
    ).page;
    assert.deepEqual(page.widens, wideningLines(rules, "en"));
    assert.ok(page.widens.length > 0, "a source added may give more");
    for (const w of page.widens) assert.ok(!page.lines.includes(w), w);
  });

  // Fails if a confirmation with the hash shown and the passphrase is not signed as the hub checks
  // it, or a rejection likewise.
  it("proposal.confirm, proposal.reject: signed over the content shown", async (t) => {
    const { inbox } = rig(t);
    const hash = contentHash(contentOf());
    assert.deepEqual(
      await inbox.request("proposal.confirm", {
        proposal_id: ID,
        content_sha256: hash,
        proof: passphrase,
      }),
      { state: "confirmed" },
    );
    assert.deepEqual(
      await inbox.request("proposal.reject", {
        proposal_id: ID,
        content_sha256: hash,
        proof: passphrase,
      }),
      { state: "rejected" },
    );
  });

  // Fails if the content changed since it was shown (another hash) is signed anyway, or a
  // challenge is even asked for then.
  it("content changed since shown: content_changed, nothing signed", async (t) => {
    let content = contentOf();
    const { inbox, ops } = rig(t, { content: () => content });
    const hash = contentHash(content);
    content = contentOf({ params: { device_name: "another", device: "F".repeat(43) } });
    assert.equal(
      await code(
        inbox.request("proposal.confirm", {
          proposal_id: ID,
          content_sha256: hash,
          proof: passphrase,
        }),
      ),
      "content_changed",
    );
    assert.ok(!ops.some((o) => o.op === "proposal.challenge" || o.op === "proposal.confirm"));
  });

  // Fails if a proof of a kind not in PRESENCE (even carrying the right passphrase), none, or one
  // without its passphrase is anything but bad_proof; or a hash or an id not of their form is
  // anything but bad_request; with nothing sent to be decided.
  it("bad proofs and parameters: bad_proof, bad_request, nothing decided", async (t) => {
    const { inbox, ops } = rig(t);
    const hash = contentHash(contentOf());
    for (const proof of [
      { kind: "passkey", passphrase: PASS },
      { passphrase: PASS },
      { kind: "passphrase" },
      undefined,
    ]) {
      assert.equal(
        await code(
          inbox.request("proposal.confirm", { proposal_id: ID, content_sha256: hash, proof }),
        ),
        "bad_proof",
        JSON.stringify(proof),
      );
    }
    for (const params of [
      { proposal_id: ID, content_sha256: "short", proof: passphrase },
      { proposal_id: "x", content_sha256: hash, proof: passphrase },
    ]) {
      assert.equal(
        await code(inbox.request("proposal.confirm", params)),
        "bad_request",
        JSON.stringify(params),
      );
    }
    assert.ok(!ops.some((o) => o.op === "proposal.confirm"), "nothing decided");
    assert.deepEqual(PRESENCE, ["passphrase"]);
  });

  // Fails if the inbox answers on a device not on a LAN hub (joined to none, or to a cloud
  // deployment) instead of not_lan.
  it("not on a LAN hub: not_lan", async (t) => {
    for (const cloud of ["none", "cloud"] as const) {
      const { inbox, ops } = rig(t, { cloud });
      for (const op of ["proposals.list", "proposal.show", "joins.list"]) {
        assert.equal(
          await code(inbox.request(op, { proposal_id: ID })),
          "not_lan",
          `${cloud} ${op}`,
        );
      }
      assert.deepEqual(ops, [], "the hub not asked");
    }
  });

  // Fails if what a joining device says of itself (its name, its address) is given with its
  // control characters, which a page or a terminal could take as anything but text.
  it("joins.list: what the joining device says, its control characters replaced", async (t) => {
    const { inbox } = rig(t, {
      joins: [
        {
          index: 1,
          device_name: "box\u001b[2J\u202e",
          address: "10.0.0.9\n",
          created: "t",
          rejoin: false,
        },
      ],
    });
    const [j] = (await inbox.request("joins.list", {})) as Record<string, unknown>[];
    assert.equal(j?.["device_name"], "box?[2J?");
    assert.equal(j?.["address"], "10.0.0.9?");
  });

  // Fails if a proposal's kind, as proposals.list or proposal.show gives it, keeps its control
  // characters (the hub's say: the page shows it as text only).
  it("proposals.list, proposal.show: the kind's control characters replaced", async (t) => {
    const odd = "device.revoke\u001b[2J\u202e";
    const { inbox } = rig(t, { listedKind: odd, content: () => contentOf({ kind: odd }) });
    const [p] = (await inbox.request("proposals.list", {})) as Record<string, unknown>[];
    assert.equal(p?.["kind"], "device.revoke?[2J?");
    const shown = (await inbox.request("proposal.show", { proposal_id: ID })) as Record<
      string,
      unknown
    >;
    assert.equal(shown["kind"], "device.revoke?[2J?");
  });

  // Fails if the lists do not give their fields, or join.claim and join.reject do not pass the
  // index (only an index of its form).
  it("proposals.list, joins.list, join.claim, join.reject", async (t) => {
    const { inbox, ops } = rig(t);
    assert.deepEqual(await inbox.request("proposals.list", {}), [
      {
        ...{
          proposal_id: ID,
          kind: "device.revoke",
          title: 'Revoke the computer "laptop": it cannot connect any more',
        },
        ...{ created: 1, expires_at: 2, may_confirm: true },
      },
    ]);
    assert.deepEqual(await inbox.request("joins.list", {}), [
      { index: 4, device_name: "phone", address: "10.0.0.9", created: "t", rejoin: false },
    ]);
    assert.deepEqual(await inbox.request("join.claim", { index: 4 }), {
      proposal_id: "Q".repeat(22),
    });
    assert.deepEqual(await inbox.request("join.reject", { index: 4 }), {});
    assert.deepEqual(
      ops.filter((o) => o.op === "join.claim" || o.op === "join.reject").map((o) => o.params),
      [{ index: 4 }, { index: 4 }],
    );
    assert.equal(await code(inbox.request("join.claim", { index: "4" })), "bad_request");
  });

  // Fails if hub.addresses does not give hub start's candidates with the port listened on.
  it("hub.addresses: the candidates, port 7443", async (t) => {
    const { inbox } = rig(t, { addresses: ["192.168.1.20", "10.0.0.5", "8.8.8.8"] });
    assert.deepEqual(await inbox.request("hub.addresses", {}), [
      { address: "192.168.1.20:7443", interface: "en0" },
      { address: "10.0.0.5:7443", interface: "en0" },
    ]);
  });
});

describe("hub.accept from the page (4.13, 5.11)", () => {
  const handover = (device: string) =>
    contentOf({ kind: "hub.handover", params: { device, device_name: "box" } });
  const accept = (content: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    proposal_id: ID,
    content_sha256: contentHash(content),
    proof: passphrase,
    ...over,
  });
  const taken = (local: { op: string; params: Record<string, unknown> }[]) =>
    local.filter((l) => l.op === "hub.accept" && l.params["check"] !== true);

  // Fails if a hand-over to this device is not confirmed (signed as the hub checks) and then
  // taken over on the address chosen, or the reply carries more than address, fingerprint, epoch.
  it("a hand-over to this device: confirmed, then taken over", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content });
    content = handover(r.device);
    assert.deepEqual(await r.inbox.request("hub.accept", accept(content)), {
      address: "192.168.1.20:7443",
      fingerprint: "F",
      epoch: 2,
    });
    assert.ok(r.ops.some((o) => o.op === "proposal.confirm"));
    assert.deepEqual(r.probed, ["192.168.1.20:7443"]);
    const [t1] = taken(r.local);
    assert.equal(t1?.params["port"], 7443);
    const listen = t1?.params["listen"] as { address: string } | undefined;
    assert.equal(listen?.address, "192.168.1.20");
  });

  // Fails if, the connection just gone, taking over fails with offline at once instead of having
  // the device connect and going on: the hand-over confirmed or under way; if it waits when the
  // old hub is needed no more; or if the page's other requests, asked again and again, wait too.
  it("the connection just gone: connected again, then taken over", async (t) => {
    let content: Record<string, unknown> = {};
    const connects = (r: ReturnType<typeof rig>) =>
      r.local.filter((l) => l.op === "device.connect").length;
    const first = rig(t, { content: () => content, down: true });
    content = handover(first.device);
    assert.equal(await code(first.inbox.request("hub.accept", accept(content))), null);
    assert.deepEqual([connects(first), taken(first.local).length], [1, 1]);
    for (const [stage, asked] of [
      ["committing", 1],
      ["committed", 0],
    ] as const) {
      const underWay = { proposal_id: ID, stage };
      const r = rig(t, { content: () => content, down: true, underWay });
      assert.equal(await code(r.inbox.request("hub.accept", accept(content))), null, stage);
      assert.deepEqual([connects(r), taken(r.local).length], [asked, 1], stage);
      const at = (op: string) => r.local.findIndex((l) => l.op === op && !l.params["check"]);
      assert.ok(asked === 0 || at("device.connect") < at("hub.accept"), "waited for first");
    }
    const list = rig(t, { down: true });
    assert.equal(await code(list.inbox.request("proposals.list", {})), "offline");
    assert.equal(connects(list), 0);
  });

  // Fails if a hand-over to another device, or a proposal of another kind, is confirmed or taken
  // over: refused before anything is signed.
  it("another device's hand-over, or another kind: not_allowed, nothing signed", async (t) => {
    for (const make of [
      () => handover("Z".repeat(43)),
      (me: string) => contentOf({ params: { device: me, device_name: "box" } }),
    ]) {
      let content: Record<string, unknown> = {};
      const r = rig(t, { content: () => content });
      content = make(r.device);
      assert.equal(await code(r.inbox.request("hub.accept", accept(content))), "not_allowed");
      assert.ok(!r.ops.some((o) => o.op === "proposal.challenge"));
      assert.deepEqual(taken(r.local), []);
    }
  });

  // Fails if the content changed since shown, or a port taken, lets anything be signed.
  it("content changed or the port taken: nothing signed", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content });
    content = handover(r.device);
    const shown = accept(content);
    content = { ...content, exp: 1_800_000_901 };
    assert.equal(await code(r.inbox.request("hub.accept", shown)), "content_changed");
    let busy: Record<string, unknown> = {};
    const b = rig(t, { content: () => busy, busy: "the port is taken" });
    busy = handover(b.device);
    assert.equal(await code(b.inbox.request("hub.accept", accept(busy))), "not_allowed");
    for (const x of [r, b]) {
      assert.ok(!x.ops.some((o) => o.op === "proposal.challenge"));
      assert.deepEqual(taken(x.local), []);
    }
  });

  // Fails if a host attached does not need same_user (the consequence seen), as hub start.
  it("a host attached: same_user needed", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content, accounts: [{ host: "claude" }] });
    content = handover(r.device);
    assert.equal(await code(r.inbox.request("hub.accept", accept(content))), "not_allowed");
    assert.deepEqual(taken(r.local), []);
    await r.inbox.request("hub.accept", accept(content, { same_user: true }));
    assert.equal(taken(r.local).length, 1);
  });

  // Fails if a host attached cannot be told (local.status fails) and same_user is not asked for:
  // what cannot be told is taken as attached, as hub start takes it.
  it("whether a host is attached cannot be told: same_user needed", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content, accounts: "fails" });
    content = handover(r.device);
    assert.equal(await code(r.inbox.request("hub.accept", accept(content))), "not_allowed");
    assert.deepEqual(taken(r.local), []);
  });

  // Fails if a hand-over under way for another proposal is gone on with under this one's id
  // (checked here, not only by the local process).
  it("under way for another proposal: not_allowed, nothing taken over", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, {
      content: () => content,
      underWay: { proposal_id: "O".repeat(22), stage: "transferred" },
    });
    content = handover(r.device);
    assert.equal(await code(r.inbox.request("hub.accept", accept(content))), "not_allowed");
    assert.ok(!r.ops.some((o) => o.op === "proposal.challenge"));
    assert.deepEqual(taken(r.local), []);
  });

  // Fails if proposal.confirm confirms a hand-over of the hub to this device (5.11: only
  // hub.accept gives that confirmation), or refuses rejecting it, or a hand-over to another
  // device (an administrator's first confirmation).
  it("proposal.confirm of a hand-over to this device: not_allowed; reject as ever", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content });
    content = handover(r.device);
    const shown = { proposal_id: ID, content_sha256: contentHash(content), proof: passphrase };
    assert.equal(await code(r.inbox.request("proposal.confirm", shown)), "not_allowed");
    assert.ok(!r.ops.some((o) => o.op === "proposal.challenge"), "nothing signed");
    const answer = (p: Promise<unknown>) => p.catch((e: { code?: string }) => ({ error: e.code }));
    assert.deepEqual(await answer(r.inbox.request("proposal.reject", shown)), {
      state: "rejected",
    });
    // Another device's hand-over, and another kind naming this device: confirmed as ever.
    for (const other of [
      handover("Z".repeat(43)),
      contentOf({ params: { device: r.device, device_name: "box" } }),
    ]) {
      content = other;
      assert.deepEqual(
        await answer(
          r.inbox.request("proposal.confirm", { ...shown, content_sha256: contentHash(other) }),
        ),
        { state: "confirmed" },
        String(other["kind"]),
      );
    }
  });

  // Fails if listen may be anything but one of hub.addresses (or absent with only one).
  it("listen: one of hub.addresses", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content, addresses: ["192.168.1.20", "10.0.0.5"] });
    content = handover(r.device);
    for (const listen of [undefined, "8.8.8.8:7443", "10.0.0.5:9000"]) {
      assert.equal(
        await code(r.inbox.request("hub.accept", accept(content, { listen }))),
        "bad_request",
        String(listen),
      );
    }
    await r.inbox.request("hub.accept", accept(content, { listen: "10.0.0.5:7443" }));
    const listen = taken(r.local)[0]?.params["listen"] as { address: string } | undefined;
    assert.equal(listen?.address, "10.0.0.5");
  });

  // Fails if a hand-over the hub has not confirmed (pending still: the first confirmation not
  // given) is taken over.
  it("not confirmed by the hub: not taken over", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content, state: "pending" });
    content = handover(r.device);
    assert.equal(await code(r.inbox.request("hub.accept", accept(content))), "not_allowed");
    assert.deepEqual(taken(r.local), []);
  });

  // Fails if hub.accept's second confirmation is not under the proof of presence's guardrails:
  // a wrong passphrase anything but bad_passphrase, not counted for the session (its next try
  // waits), or the hub taken over all the same.
  it("a wrong passphrase: bad_passphrase, counted, not taken over", async (t) => {
    let content: Record<string, unknown> = {};
    const r = rig(t, { content: () => content });
    content = handover(r.device);
    const wrong = { kind: "passphrase", passphrase: "not the passphrase at all" };
    for (let i = 0; i < 2; i++) {
      assert.equal(
        await code(r.inbox.request("hub.accept", accept(content, { proof: wrong }))),
        "bad_passphrase",
      );
    }
    assert.deepEqual(r.sleeps, [1000], "the second try waited");
    assert.ok(!r.ops.some((o) => o.op === "proposal.confirm"));
    assert.deepEqual(taken(r.local), []);
  });

  // Fails if a hand-over under way for this proposal is confirmed again rather than gone on with
  // (the hub's content is no hand-over now, as when it is no longer pending: never fetched).
  it("under way: goes on without confirming again", async (t) => {
    const r = rig(t, { underWay: { proposal_id: ID, stage: "transferred" } });
    assert.equal(await code(r.inbox.request("hub.accept", accept(contentOf()))), null);
    assert.ok(!r.ops.some((o) => o.op === "proposal.challenge"));
    assert.equal(taken(r.local).length, 1);
  });
});

describe("the proof of presence's guardrails (4.13)", () => {
  const confirm = (inbox: UiInbox, pass: string, proof?: unknown) =>
    inbox.request("proposal.confirm", {
      proposal_id: ID,
      content_sha256: contentHash(contentOf()),
      proof: proof ?? { kind: "passphrase", passphrase: pass },
    });

  // Fails if a wrong passphrase is anything but bad_passphrase, the same session's next unlock
  // does not wait 1 s doubling up to 60 s, another session waits for it, every FAILURE_HINT in a
  // row is not told in the terminal, the passphrase shows in what is told or answered, or a right
  // passphrase does not clear the count.
  it("wrong passphrases: bad_passphrase, the session waits longer, the terminal told", async (t) => {
    const r = rig(t);
    const wrong = "not the passphrase at all";
    const answers: unknown[] = [];
    for (let i = 0; i < 8; i++) answers.push(await failure(confirm(r.inbox, wrong)));
    for (const a of answers) assert.equal((a as { code: string }).code, "bad_passphrase");
    const waits = [1, 2, 4, 8, 16, 32, 60].map((s) => s * 1000);
    assert.deepEqual(r.sleeps, waits, "before the 2nd to the 8th");
    assert.equal(BACKOFF_FIRST_MS, 1000);
    assert.equal(BACKOFF_MAX_MS, 60_000);
    assert.equal(r.said.length, 1, "told at the 5th in a row");
    assert.equal(FAILURE_HINT, 5);
    for (const text of [...r.said, ...answers.map((a) => JSON.stringify(a))]) {
      assert.ok(!text.includes(wrong) && !text.includes(PASS), text);
    }
    // Another session is not held up by this one's.
    assert.deepEqual(await confirm(r.inboxFor("session-b"), PASS), { state: "confirmed" });
    assert.equal(r.sleeps.length, 7);
    // This one waits once more, then the right passphrase clears the count.
    assert.deepEqual(await confirm(r.inbox, PASS), { state: "confirmed" });
    assert.deepEqual(r.sleeps.slice(7), [60_000]);
    assert.equal((await failure(confirm(r.inbox, wrong)))?.code, "bad_passphrase");
    assert.equal(r.sleeps.length, 8, "no wait after a right one");
    assert.equal((await failure(confirm(r.inbox, wrong)))?.code, "bad_passphrase");
    assert.deepEqual(r.sleeps.slice(8), [1000], "counted from one again");
  });

  // Fails if a session waiting after its wrong passphrases holds up another session's unlock (the
  // wait is that session's, before the turn): B's right passphrase is answered while A waits.
  it("a session waiting does not hold up another", async (t) => {
    const r = rig(t);
    let clock = 0;
    const gates: (() => void)[] = [];
    const presence = new Presence({
      say: () => {},
      now: () => clock,
      // A's wait ends only when let go.
      sleep: (ms) =>
        new Promise<void>((resolve) =>
          gates.push(() => {
            clock += ms;
            resolve();
          }),
        ),
      unlock: async (_file, pass) => {
        if (pass !== PASS) throw new WrongPassphraseError("wrong");
        return {} as never;
      },
    });
    const wrong = "not the passphrase at all";
    await assert.rejects(presence.unlock("a", r.home, wrong), { code: "bad_passphrase" });
    const a = failure(presence.unlock("a", r.home, wrong));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(gates.length, 1, "A waits");
    const b = presence.unlock("b", r.home, PASS).then(() => "answered");
    const held = new Promise((resolve) => setTimeout(() => resolve("held up"), 2000));
    assert.equal(await Promise.race([b, held]), "answered");
    gates.shift()?.();
    assert.equal((await a)?.code, "bad_passphrase");
  });

  // Fails if the confirm key is unlocked on the event loop (scrypt run synchronously): nothing
  // else of the process is answered while it runs.
  it("unlocking does not hold up the process", async (t) => {
    const r = rig(t);
    const presence = new Presence({ say: () => {} });
    let ticks = 0;
    let done = false;
    const unlocking = presence.unlock("s", r.home, PASS).finally(() => {
      done = true;
    });
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      ticks++;
    }
    await unlocking;
    assert.ok(ticks >= 3, `the event loop turned ${ticks} times while scrypt ran`);
  });

  // Fails if a passphrase of a length no passphrase has is unlocked with (scrypt run) rather than
  // answered bad_passphrase, or not counted.
  it("a passphrase too short or too long: bad_passphrase, nothing unlocked", async (t) => {
    let unlocked = 0;
    const presence = new Presence({
      say: () => {},
      sleep: async () => {},
      unlock: async () => {
        unlocked++;
        throw new Error("not to be unlocked");
      },
    });
    const r = rig(t);
    for (const pass of ["short", "x".repeat(1025)]) {
      await assert.rejects(presence.unlock("s", r.home, pass), { code: "bad_passphrase" });
    }
    assert.equal(unlocked, 0);
  });

  // Fails if a device without a confirm key answers anything but no_confirm_key.
  it("no confirm key: no_confirm_key", async (t) => {
    const r = rig(t, { noKey: true });
    assert.equal(await code(confirm(r.inbox, PASS)), "no_confirm_key");
  });

  // Fails if two unlocks run at once, or more than QUEUE_MAX waiting are not answered busy.
  it("one unlock at a time; more than QUEUE_MAX waiting: busy", async (t) => {
    const r = rig(t);
    let running = 0;
    let most = 0;
    const gates: (() => void)[] = [];
    const presence = new Presence({
      say: () => {},
      sleep: async () => {},
      unlock: async () => {
        running++;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => gates.push(resolve));
        running--;
        return {} as never;
      },
    });
    const all = Array.from({ length: QUEUE_MAX + 2 }, (_, i) =>
      failure(presence.unlock(`s${i}`, r.home, PASS)),
    );
    // Let each go: the one running ends, the next starts (one gate more than needed: with no
    // busy, the last one ends too, and the answers say so).
    for (let i = 0; i < QUEUE_MAX + 2; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      gates.shift()?.();
    }
    const results = await Promise.all(all);
    assert.deepEqual(
      results.map((x) => x?.code ?? "ok"),
      [...Array(QUEUE_MAX + 1).fill("ok"), "busy"],
    );
    assert.equal(most, 1);
  });

  // Fails if the passphrase is kept past its request: one confirmation without a proof after a
  // right one is decided.
  it("the passphrase is not kept: a request without a proof is not decided", async (t) => {
    const r = rig(t);
    assert.deepEqual(await confirm(r.inbox, PASS), { state: "confirmed" });
    assert.equal(await code(confirm(r.inbox, PASS, { kind: "passphrase" })), "bad_proof");
    assert.equal(
      await code(
        r.inbox.request("proposal.confirm", {
          proposal_id: ID,
          content_sha256: contentHash(contentOf()),
        }),
      ),
      "bad_proof",
    );
    assert.equal(r.ops.filter((o) => o.op === "proposal.confirm").length, 1);
  });
});
