import assert from "node:assert/strict";
import { createHash, randomBytes, verify } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { wideningLines } from "../src/cli/confirm-page.ts";
import { RequestError } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { createConfirmKey, publicKeyOf } from "../src/confirm-key.ts";
import { deviceKey } from "../src/device-key.ts";
import { confirmationPreimage } from "../src/hub/lan/confirm-preimage.ts";
import { canonicalize } from "../src/hub/proposals/jcs.ts";
import { contentHash, PRESENCE, UiInbox } from "../src/ui/inbox.ts";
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
    initiator: { user: "lan:julian", device_name: "box", device: "E".repeat(43) },
    exp: 1_800_000_900,
    created: 1_800_000_000,
    ...over,
  };
}

/**
 * A UiInbox against a fake hub behind cloud.control: proposal.confirm and proposal.reject checked
 * as the hub checks them (the signature over the content's JCS hash, the network id, the nonce).
 */
function rig(t: TestContext, o: { lan?: boolean; content?: () => Record<string, unknown> } = {}) {
  const sb = new Sandbox(t);
  const jwk = createConfirmKey(sb.home, PASS);
  if (o.lan !== false) {
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(sb.home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
      network_id: NETWORK,
    });
  }
  const ops: { op: string; params: Record<string, unknown> }[] = [];
  const content = o.content ?? (() => contentOf());
  const inbox = new UiInbox({
    home: sb.home,
    control: async (op, params = {}) => {
      ops.push({ op, params });
      if (op === "proposal.list") {
        return [
          { proposal_id: ID, kind: "device.revoke", created: 1, expires_at: 2, may_confirm: true },
        ] as unknown as Record<string, unknown>;
      }
      if (op === "proposal.show") return { state: "pending", content: content() };
      if (op === "proposal.challenge") return { nonce: randomBytes(32).toString("base64url") };
      if (op === "join.list") {
        return [
          { index: 4, device_name: "phone", address: "10.0.0.9", created: "t", rejoin: false },
        ] as unknown as Record<string, unknown>;
      }
      if (op === "join.claim") return { proposal_id: "Q".repeat(22) };
      if (op === "join.reject") return {};
      const kind = op === "proposal.reject" ? "reject" : "confirm";
      const hash = createHash("sha256").update(canonicalize(content())).digest();
      const ok = verify(
        "sha256",
        confirmationPreimage(kind, NETWORK, hash, params["nonce"] as string),
        { key: publicKeyOf(jwk), dsaEncoding: "ieee-p1363" },
        Buffer.from(params["signature"] as string, "base64url"),
      );
      if (!ok) throw new RequestError({ code: "bad_credential", message: "the signature" });
      return { state: kind === "reject" ? "rejected" : "confirmed" };
    },
  });
  return { inbox, ops };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { code?: string }) => e.code,
  );

const passphrase = { kind: "passphrase", passphrase: PASS };

describe("the decision inbox (4.13)", () => {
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
    assert.match(page.title, /device\.revoke/);
    assert.ok(page.lines.some((l) => l.includes("laptop")));
    assert.deepEqual(page.widens, []);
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
    assert.deepEqual(page.widens, wideningLines(rules));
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

  // Fails if a wrong passphrase, a proof of another kind or none, or a hash or id not of their
  // form is anything but bad_request with nothing sent to be decided.
  it("bad proofs and parameters: bad_request, nothing decided", async (t) => {
    const { inbox, ops } = rig(t);
    const hash = contentHash(contentOf());
    for (const params of [
      { proposal_id: ID, content_sha256: hash, proof: { kind: "passphrase", passphrase: "wrong" } },
      { proposal_id: ID, content_sha256: hash, proof: { kind: "passkey" } },
      { proposal_id: ID, content_sha256: hash },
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

  // Fails if the inbox answers on a device not on a LAN hub instead of not_lan.
  it("not on a LAN hub: not_lan", async (t) => {
    const { inbox, ops } = rig(t, { lan: false });
    for (const op of ["proposals.list", "proposal.show", "joins.list"]) {
      assert.equal(await code(inbox.request(op, { proposal_id: ID })), "not_lan", op);
    }
    assert.deepEqual(ops, [], "the hub not asked");
  });

  // Fails if the lists do not give their fields, or join.claim and join.reject do not pass the
  // index (only an index of its form).
  it("proposals.list, joins.list, join.claim, join.reject", async (t) => {
    const { inbox, ops } = rig(t);
    assert.deepEqual(await inbox.request("proposals.list", {}), [
      { proposal_id: ID, kind: "device.revoke", created: 1, expires_at: 2, may_confirm: true },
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
});
