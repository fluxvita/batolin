import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AccountLink, remoteAccounts } from "../src/cloud/account-link.ts";
import type { AccountStatus } from "../src/local/admin.ts";

// The accounts' quotas across this user's devices (5.10 account.report, account.list; 0033).

const REF = "QWxpY2VBY2NvdW50UmVmMDE";
const account = (level: "ok" | "near"): AccountStatus => ({
  account_ref: REF,
  host: "claude-code",
  account_label: "work",
  config_dir: null,
  quota: {
    state: "known",
    windows: [
      { group: null, name: "five_hour", used_percent: level === "ok" ? 10 : 85, resets_at: null },
    ],
    level,
    source: "status_line",
    observed_at: "2026-12-18T10:00:00.000Z",
  },
});

function link(reply: (op: string) => Record<string, unknown>) {
  const sent: [string, Record<string, unknown>][] = [];
  let accounts = [account("ok")];
  const now = 1_800_000_000_000;
  const l = new AccountLink({
    accounts: () => accounts,
    request: async (op, params) => {
      sent.push([op, params]);
      return reply(op);
    },
    log: () => {},
    // Hold the clock so a pause between two remote() calls cannot expire ACCOUNT_LIST_REUSE_MS.
    now: () => now,
  });
  return { l, sent, set: (a: AccountStatus[]) => (accounts = a) };
}

describe("AccountLink", () => {
  // Fails if an account is not reported once per connection (without config_dir), again only when
  // its quota changed, or anything is reported while not connected.
  it("reported once per connection; again on change", async () => {
    const { l, sent, set } = link(() => ({ ok: true, result: {} }));
    await l.changed();
    assert.equal(sent.length, 0, "not connected");
    await l.ready();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.[0], "account.report");
    assert.equal("config_dir" in (sent[0]?.[1] ?? {}), false);
    await l.changed();
    assert.equal(sent.length, 1, "unchanged: not again");
    set([account("near")]);
    await l.changed();
    assert.equal(sent.length, 2);
    await l.ready();
    assert.equal(sent.length, 3, "a new connection: every account again");
  });

  // Fails if a cloud that does not know account.report (unknown_op) is asked again on that
  // connection, or account.list is asked of it.
  it("an earlier cloud (unknown_op): no more on that connection", async () => {
    const { l, sent, set } = link(() => ({ ok: false, error: { code: "unknown_op" } }));
    await l.ready();
    set([account("near")]);
    await l.changed();
    assert.deepEqual(await l.remote(), []);
    assert.equal(sent.length, 1);
  });

  // Fails if account.list's answer is not checked (one that does not pass dropped, a bad quota
  // unknown), not reused within a second, or anything is had while not connected.
  it("remote: checked, reused; none offline", async () => {
    const answer = [
      { ...account("near"), config_dir: undefined, device_name: "laptop" },
      { ...account("ok"), account_ref: "x", device_name: "laptop" },
      { ...account("ok"), account_ref: `${REF}2`, device_name: "a\u0007b" },
      {
        ...account("ok"),
        account_ref: `${REF}3`,
        device_name: "mac",
        quota: { state: "known", windows: "all" },
      },
    ];
    const { l, sent } = link((op) =>
      op === "account.list" ? { ok: true, result: answer } : { ok: true, result: {} },
    );
    assert.deepEqual(await l.remote(), [], "not connected");
    await l.ready();
    const got = await l.remote();
    assert.deepEqual(
      got.map((a) => [a.device_name, a.quota.state]),
      [
        ["laptop", "known"],
        ["mac", "unknown"],
      ],
    );
    await l.remote();
    assert.equal(sent.filter(([op]) => op === "account.list").length, 1, "reused");
    l.state("offline");
    assert.deepEqual(await l.remote(), []);
  });
});

// Fails if remoteAccounts takes what is not an array, or keeps an item without a valid
// identifier, host, label or device name.
it("remoteAccounts", () => {
  assert.deepEqual(remoteAccounts({}), []);
  assert.deepEqual(
    remoteAccounts([{ account_ref: REF, host: "claude-code", account_label: "w" }]),
    [],
  );
});

// Fails if accounts.changed (5.11) does not make the next remote() ask account.list again (the
// answer kept for a second would hide the change), or the listeners are not told; or another
// event is taken for it.
it("accounts.changed: asked again, listeners told", async () => {
  let lists = 0;
  const { l } = link((op) => {
    if (op === "account.list") lists++;
    return { ok: true, result: [] };
  });
  await l.ready();
  await l.remote();
  await l.remote();
  assert.equal(lists, 1, "kept for a second");
  let told = 0;
  l.onRemoteChanged(() => told++);
  assert.equal(l.event({ event: "proposals.changed" }), false);
  assert.equal(l.event({ event: "accounts.changed" }), true);
  await l.remote();
  assert.equal(lists, 2, "asked again");
  assert.equal(told, 1);
});

// Fails if an account.list out when accounts.changed comes is kept (its answer from before the
// change would be used for a second), rather than asked again.
it("accounts.changed while account.list is out: its answer not kept", async () => {
  let lists = 0;
  let release: () => void = () => {};
  const { l } = link((op) => {
    if (op === "account.list") lists++;
    return { ok: true, result: [] };
  });
  await l.ready();
  // The first account.list hangs until released.
  const slow = new Promise<void>((r) => {
    release = r;
  });
  const original = (l as unknown as { o: { request: (op: string) => Promise<unknown> } }).o;
  const ask = original.request;
  original.request = async (op: string) => {
    if (op === "account.list" && lists === 0) {
      await slow;
    }
    return ask(op);
  };
  const out = l.remote();
  l.event({ event: "accounts.changed" });
  release();
  await out;
  await l.remote();
  assert.equal(lists, 2, "asked again: the answer from before the change was not kept");
});
