import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { noticeText, notYou } from "../src/cli/notices.ts";
import type { Client } from "../src/client.ts";
import { RequestError } from "../src/client.ts";
import { createConfirmKey } from "../src/confirm-key.ts";
import { thumbprint } from "../src/hub/jws.ts";
import { CliBackend } from "../src/ui/backend.ts";
import {
  enrichNotice,
  noticeDismissParams,
  noticeListParams,
  parseNoticesSummary,
} from "../src/ui/notices.ts";
import {
  createHubNoticesController,
  formatNoticeTime,
  hubNoticesHeading,
  normalizeHubNotice,
  parseNoticesCount,
} from "../src/ui/page/hub-notices.js";
import { UiServer } from "../src/ui/server.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// Hub and cloud notices in batolin ui (#1004):
//   - Backend contract: strict `notice.list` / `notice.dismiss` param validation, `worthTelling`
//     excluding this device's own first confirm key from BOTH list and `waiting` count across
//     `local.status`, `local.follow`, and `board.follow`, exact CLI wording via `cli/notices.ts`,
//     and silent degradation on older local processes.
//   - Page controller contract: no auto-dismiss, no "Put all away", per-item dismiss strictly by
//     `id` (never `seq`), account-safety notices locked until opened to read full text + `not_you`,
//     90-day history pagination, and zero overwrite of unrelated `localRawStatus` fields.

type FakeNode = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  type: string;
  title: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((ev: unknown) => void)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  append: (...ns: FakeNode[]) => void;
  replaceChildren: (...ns: FakeNode[]) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (ev: string, fn: (ev: unknown) => void) => void;
  click: () => void;
};

function installDom() {
  const prevDoc = (globalThis as Record<string, unknown>)["document"];
  const byId = new Map<string, FakeNode>();
  const makeEl = (tag: string, id = ""): FakeNode => {
    const set = new Set<string>();
    const node: FakeNode = {
      tag,
      id,
      className: "",
      textContent: "",
      hidden: false,
      disabled: false,
      type: "",
      title: "",
      dataset: {},
      attrs: {},
      children: [],
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) set.add(c);
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
        },
        contains: (c) => set.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
        },
      },
      append: (...ns) => {
        for (const n of ns) node.children.push(n);
      },
      replaceChildren: (...ns) => {
        node.children = [...ns];
      },
      setAttribute: (k, v) => {
        node.attrs[k] = String(v);
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      click: () => {
        if (node.disabled) return;
        for (const fn of node.listeners["click"] ?? []) fn({ target: node });
      },
    };
    return node;
  };

  for (const id of ["hub-notices", "hub-notices-panel", "hub-notices-pill"]) {
    const el = makeEl("div", id);
    el.hidden = true;
    byId.set(id, el);
  }

  (globalThis as Record<string, unknown>)["document"] = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
  };

  const findAll = (root: FakeNode, pred: (n: FakeNode) => boolean): FakeNode[] => {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  };

  const textOf = (root: FakeNode): string => {
    const parts: string[] = [];
    const walk = (n: FakeNode) => {
      if (n.textContent) parts.push(n.textContent);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return parts.join(" ");
  };

  return {
    el: (id: string) => byId.get(id) ?? null,
    findAll,
    textOf,
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>)["document"];
      else (globalThis as Record<string, unknown>)["document"] = prevDoc;
    },
  };
}

function flush(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

describe("ui/notices parameter validation and enrichment (#1004)", () => {
  it("validates notice.dismiss ids strictly (exactly one non-empty string, no batch or extra keys)", () => {
    assert.deepEqual(noticeDismissParams({ ids: ["n1"] }), { ids: ["n1"] });

    for (const bad of [
      {},
      { ids: [] },
      { ids: ["n1", "n2"] },
      { ids: [""] },
      { ids: [123] },
      { ids: ["n1"], seq: 1 },
      { seqs: [1] },
      { all: true },
    ]) {
      assert.throws(
        () => noticeDismissParams(bad as Record<string, unknown>),
        (err: unknown) => err instanceof RequestError && err.code === "bad_request",
        JSON.stringify(bad),
      );
    }
  });

  it("validates notice.list params and rejects unknown keys", () => {
    assert.deepEqual(noticeListParams({}), {});
    assert.deepEqual(noticeListParams({ said: true, limit: 50, before: "n-1" }), {
      said: true,
      limit: 50,
      before: "n-1",
    });
    for (const bad of [
      { said: "yes" },
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { before: "" },
      { unknown: 1 },
    ]) {
      assert.throws(
        () => noticeListParams(bad as Record<string, unknown>),
        (err: unknown) => err instanceof RequestError && err.code === "bad_request",
        JSON.stringify(bad),
      );
    }
  });

  it("reuses cli/notices.ts wording for account-safety, hub.*, and collaborator notices", () => {
    const devAdded = {
      id: "n-dev",
      action: "device.added",
      device: "work-mac",
      reason: "device_code",
      at: 1_760_000_000,
    };
    const lanDev = enrichNotice(devAdded, "the hub");
    assert.equal(lanDev.text, noticeText(devAdded, "the hub", "en"));
    assert.equal(lanDev.of_own_account, true);
    assert.equal(lanDev.not_you, notYou("the hub", "en"));

    const cloudDev = enrichNotice(devAdded, "the cloud");
    assert.equal(cloudDev.text, noticeText(devAdded, "the cloud", "en"));
    assert.equal(cloudDev.of_own_account, true);
    assert.equal(cloudDev.not_you, notYou("the cloud", "en"));

    const superseded = {
      id: "n-sup",
      action: "hub.superseded",
      reason: "ABCD-1234",
      address: "10.0.0.9:4321",
      since: 1_760_000_000,
      at: 1_760_000_100,
    };
    const sup = enrichNotice(superseded, "the hub");
    assert.equal(sup.of_own_account, true);
    assert.equal(sup.not_you, null, "hub.superseded already includes what to do in its own text");
    assert.equal(sup.text, noticeText(superseded, "the hub", "en"));

    const left = {
      id: "n-left",
      action: "collaborator.left",
      account: "lan:bob",
      line: "team",
      at: 1_760_000_200,
    };
    const leftEnriched = enrichNotice(left, "the hub");
    assert.equal(leftEnriched.of_own_account, false);
    assert.equal(leftEnriched.not_you, null);
    assert.equal(leftEnriched.text, noticeText(left, "the hub", "en"));

    assert.equal(parseNoticesSummary(null), null);
    assert.equal(parseNoticesSummary({ waiting: -1, rev: 0 }), null);
    assert.deepEqual(parseNoticesSummary({ waiting: 2, rev: 5 }), { waiting: 2, rev: 5 });
  });
});

describe("CliBackend notices filtering via worthTelling and degradation (#1004)", () => {
  function setupBackend(
    t: TestContext,
    opts: {
      status: () => Record<string, unknown>;
      list?: (params: Record<string, unknown>) => unknown;
      dismiss?: (params: Record<string, unknown>) => unknown;
      localEvents?: Record<string, unknown>[];
    },
  ) {
    const sb = new Sandbox(t);
    const asked: { op: string; params: Record<string, unknown> }[] = [];
    let emitLocal: ((e: Record<string, unknown>) => void) | null = null;
    const client = {
      request: async (op: string, params: Record<string, unknown> = {}) => {
        asked.push({ op, params });
        if (op === "line.list") return [{ line: "default" }];
        if (op === "local.status") return opts.status();
        if (op === "notice.list") {
          if (opts.list === undefined) {
            throw new RequestError({ code: "unknown_op", message: "unknown request" });
          }
          return opts.list(params);
        }
        if (op === "notice.dismiss") {
          return opts.dismiss?.(params) ?? {};
        }
        return {};
      },
      stream: async (op: string, _p: unknown, onEvent: (e: Record<string, unknown>) => void) => {
        if (op === "local.follow") {
          emitLocal = onEvent;
          setImmediate(() => {
            onEvent({ event: "status", status: opts.status() });
            for (const extra of opts.localEvents ?? []) onEvent(extra);
          });
        }
        return { id: "s1", result: null, ended: new Promise(() => {}), close: async () => {} };
      },
      onClose: () => {},
      close: () => {},
    } as unknown as Client;
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      signal: new AbortController().signal,
      json: true,
    } as unknown as CommandContext;
    const b = new CliBackend({
      ctx,
      home: sb.home,
      language: "en",
      connect: async () => client,
    });
    b.begin(client);
    t.after(() => b.stop());
    return {
      b,
      sb,
      asked,
      pushLocal: (status: Record<string, unknown>) => emitLocal?.({ event: "status", status }),
    };
  }

  it("excludes this device's own first confirm key from BOTH notice.list and waiting count across local.status, local.follow, and board.follow", async (t) => {
    const DEVICE_ID = "A".repeat(43);
    let ownKeyThumb = "";
    let rev = 1;
    let rawNotices: Record<string, unknown>[] = [];

    const { b, sb, pushLocal } = setupBackend(t, {
      status: () => ({
        cloud: { mode: "lan", state: "connected", device_id: DEVICE_ID, inbox_rev: 0 },
        notices: { waiting: rawNotices.length, rev },
      }),
      list: () => ({ notices: rawNotices, next: null }),
    });
    ownKeyThumb = thumbprint(createConfirmKey(sb.home, "correct horse battery"));

    // Case 1: Only waiting notice is this device's own first confirm key -> waiting MUST be 0 and list empty
    rawNotices = [
      {
        id: "n-own-first",
        seq: 1,
        action: "confirm_key.added",
        first: true,
        device_id: DEVICE_ID,
        key: ownKeyThumb,
        device: "this-mac",
        at: 1_760_000_000,
        said_at: null,
        put_away_at: null,
      },
    ];

    const status1 = (await b.request("local.status", {}, null)) as {
      notices: { waiting: number; rev: number };
    };
    assert.deepEqual(status1.notices, { waiting: 0, rev: 1 });

    const listed1 = (await b.request("notice.list", { said: false }, null)) as {
      notices: unknown[];
      next: string | null;
    };
    assert.deepEqual(listed1, { notices: [], next: null });

    const boardEvents: Record<string, unknown>[] = [];
    const bf = await b.follow("board.follow", { lines: ["default"] }, null, (e) =>
      boardEvents.push(e),
    );
    t.after(() => bf.close());
    assert.deepEqual((bf.result as Record<string, unknown>)["notices"], { waiting: 0, rev: 1 });

    // Case 2: A real notice arrives alongside the own first confirm key -> waiting === 1, list has ONLY the real one
    const realNotice = {
      id: "n-real-dev",
      seq: 2,
      action: "device.added",
      device: "other-laptop",
      reason: "device_code",
      at: 1_760_000_100,
      said_at: null,
      put_away_at: null,
    };
    rawNotices = [realNotice, ...rawNotices];
    rev = 2;
    pushLocal({ notices: { waiting: 2, rev: 2 } });
    for (let i = 0; i < 6; i++) await flush();

    const pushedNoticeEvents = boardEvents.filter((e) => e["type"] === "notices");
    assert.deepEqual(pushedNoticeEvents, [{ type: "notices", waiting: 1, rev: 2 }]);

    const listed2 = (await b.request("notice.list", { said: false }, null)) as {
      notices: { id: string; text: string; of_own_account: boolean; not_you: string | null }[];
      next: string | null;
    };
    assert.equal(listed2.notices.length, 1);
    assert.equal(listed2.notices[0]?.id, "n-real-dev");
    assert.equal(listed2.notices[0]?.text, noticeText(realNotice, "the hub", "en"));
    assert.equal(listed2.notices[0]?.of_own_account, true);
    assert.equal(listed2.notices[0]?.not_you, notYou("the hub", "en"));
  });

  it("advances pagination cursor if worthTelling filters every entry on page 1", async (t) => {
    const DEVICE_ID = "B".repeat(43);
    let ownKeyThumb = "";
    const { b, sb } = setupBackend(t, {
      status: () => ({
        cloud: { mode: "lan", state: "connected", device_id: DEVICE_ID, inbox_rev: 0 },
        notices: { waiting: 2, rev: 1 },
      }),
      list: (params) => {
        if (params["before"] === undefined) {
          return {
            notices: [
              {
                id: "n-own-first",
                action: "confirm_key.added",
                first: true,
                device_id: DEVICE_ID,
                key: ownKeyThumb,
                device: "this-mac",
                at: 1_760_000_200,
                said_at: null,
                put_away_at: null,
              },
            ],
            next: "n-own-first",
          };
        }
        return {
          notices: [
            {
              id: "n-older",
              action: "collaborator.left",
              account: "lan:bob",
              line: "team",
              at: 1_760_000_100,
              said_at: null,
              put_away_at: null,
            },
          ],
          next: null,
        };
      },
    });
    ownKeyThumb = thumbprint(createConfirmKey(sb.home, "correct horse battery"));

    const page = (await b.request("notice.list", { said: false, limit: 1 }, null)) as {
      notices: { id: string }[];
      next: string | null;
    };
    assert.deepEqual(
      page.notices.map((n) => n.id),
      ["n-older"],
    );
    assert.equal(page.next, null);
  });

  it("rejects empty or multi-id notice.dismiss at UiServer + CliBackend without forwarding to the local process", async (t) => {
    const { b, asked } = setupBackend(t, {
      status: () => ({ cloud: { mode: "lan", state: "connected", inbox_rev: 0 } }),
      dismiss: () => ({}),
    });
    const srv = new UiServer({ port: 0, backend: b, assets: new Map(), say: () => {} });
    const port = await srv.listen();
    t.after(() => srv.stop());

    const origin = `http://127.0.0.1:${port}`;
    const token = new URL(srv.url).hash.slice("#token=".length);
    const ex = (await (
      await fetch(`${origin}/${srv.prefix}/session`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      })
    ).json()) as { ok: boolean; credential: string };
    assert.equal(ex.ok, true);

    const postApi = async (params: Record<string, unknown>) =>
      (await (
        await fetch(`${origin}/${srv.prefix}/api`, {
          method: "POST",
          headers: {
            Origin: origin,
            Authorization: `Bearer ${ex.credential}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ op: "notice.dismiss", params }),
        })
      ).json()) as { ok: boolean; error?: { code?: string } };

    for (const bad of [{ ids: [] }, { ids: ["n1", "n2"] }, { seqs: [1] }]) {
      const res = await postApi(bad);
      assert.equal(res.ok, false, JSON.stringify(bad));
      assert.equal(res.error?.code, "bad_request", JSON.stringify(bad));
    }
    assert.equal(
      asked.some((a) => a.op === "notice.dismiss"),
      false,
      "rejected dismiss requests must never reach the local process",
    );

    const okRes = await postApi({ ids: ["n1"] });
    assert.equal(okRes.ok, true);
    assert.deepEqual(
      asked.filter((a) => a.op === "notice.dismiss"),
      [{ op: "notice.dismiss", params: { ids: ["n1"] } }],
    );
  });

  it("degrades silently on an older local process without notices in local.status", async (t) => {
    const { b, asked } = setupBackend(t, {
      status: () => ({ cloud: { mode: "lan", state: "connected", inbox_rev: 0 } }),
    });
    const bf = await b.follow("board.follow", { lines: ["default"] }, null, () => {});
    t.after(() => bf.close());
    assert.equal((bf.result as Record<string, unknown>)["notices"], null);
    assert.equal(
      asked.some((a) => a.op === "notice.list"),
      false,
      "older local process must not be queried with notice.list",
    );
  });
});

describe("hub-notices.js page controller (#1004)", () => {
  it("parses notices summary, formats timestamps, and picks deployment heading", () => {
    assert.equal(parseNoticesCount(null), null);
    assert.equal(parseNoticesCount({ waiting: "1", rev: 1 }), null);
    assert.deepEqual(parseNoticesCount({ waiting: 2, rev: 3 }), { waiting: 2, rev: 3 });
    assert.equal(hubNoticesHeading({ mode: "lan" }), "Notices from the hub");
    assert.equal(hubNoticesHeading({ mode: "cloud" }), "Notices from the cloud");
    assert.equal(hubNoticesHeading(null), "Notices from the cloud");
    assert.match(formatNoticeTime(1_760_000_000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(normalizeHubNotice({ id: "" }), null);
    const fallbackOwn = normalizeHubNotice({ id: "x", action: "device.added", text: "dev added" });
    assert.equal(fallbackOwn?.ofOwnAccount, true);
  });

  it("gates account-safety notices behind open-to-read with not_you beside them, puts away strictly one by id (never seq), has no Put all away, and never auto-dismisses", async () => {
    const dom = installDom();
    try {
      const calls: { op: string; params: Record<string, unknown> }[] = [];
      const receipts: { msg: string; isError: boolean }[] = [];
      let waitingList = [
        {
          id: "nid-sec-1",
          seq: 99,
          action: "device.added",
          at: 1_760_000_200,
          said_at: null,
          put_away_at: null,
          text: 'device "studio" was registered on your account (approved with a check code on one of your devices)',
          of_own_account: true,
          not_you:
            "if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)",
        },
        {
          id: "nid-info-2",
          seq: 98,
          action: "collaborator.left",
          at: 1_760_000_100,
          said_at: null,
          put_away_at: null,
          text: 'lan:bob left your line "team"',
          of_own_account: false,
          not_you: null,
        },
      ];
      const historyPage1 = [
        {
          id: "nid-past-1",
          seq: 50,
          action: "invite.accepted",
          at: 1_759_000_000,
          said_at: 1_759_000_100,
          put_away_at: null,
          text: 'lan:carol accepted your invitation to "team".',
          of_own_account: false,
          not_you: null,
        },
      ];
      const historyPage2 = [
        {
          id: "nid-past-2",
          seq: 49,
          action: "confirm_key.added",
          at: 1_758_000_000,
          said_at: 1_758_000_100,
          put_away_at: 1_758_000_100,
          text: 'a confirm key was registered for your device "laptop"',
          of_own_account: true,
          not_you:
            "if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)",
        },
      ];

      const page = {
        localRawStatus: {
          cloud: { mode: "lan" },
          current_line: "my-fleet",
          left_lines: [{ line: "other" }],
        } as Record<string, unknown>,
      };

      const ctrl = createHubNoticesController({
        page,
        ask: async (op, params = {}) => {
          calls.push({ op, params });
          if (op === "notice.list") {
            if (params["said"] === true) {
              if (params["before"] === "nid-past-1") {
                return { ok: true, result: { notices: historyPage2, next: null } };
              }
              return { ok: true, result: { notices: historyPage1, next: "nid-past-1" } };
            }
            return { ok: true, result: { notices: waitingList, next: null } };
          }
          if (op === "notice.dismiss") {
            const ids = params["ids"] as string[];
            waitingList = waitingList.filter((n) => !ids.includes(n.id));
            return { ok: true, result: {} };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
        topEl: () => dom.el("hub-notices") as never,
        opsEl: () => dom.el("hub-notices-panel") as never,
        showReceipt: (msg, isError = false) => receipts.push({ msg, isError }),
      });

      // Apply initial summary -> fetches notice.list once; NEVER calls notice.dismiss
      ctrl.applySummary({ waiting: 2, rev: 1 }, { initial: true });
      await flush();

      // Duplicate push with same rev -> deduplicated (still only 1 notice.list call)
      ctrl.applySummary({ waiting: 2, rev: 1 });
      await flush();
      assert.equal(calls.filter((c) => c.op === "notice.list").length, 1);
      assert.equal(
        calls.filter((c) => c.op === "notice.dismiss").length,
        0,
        "showing notices must never auto-dismiss",
      );

      const top = dom.el("hub-notices") as FakeNode;
      assert.equal(top.hidden, false);
      // Expand the compact top bar to inspect waiting notices
      const listToggle = dom.findAll(top, (n) =>
        n.className.includes("hn-list-toggle"),
      )[0] as FakeNode;
      assert.ok(listToggle !== undefined);
      listToggle.click();

      const allButtons = dom.findAll(top, (n) => n.tag === "button");
      assert.equal(
        allButtons.some((b) => /put all away|dismiss all|clear all/i.test(b.textContent)),
        false,
        "must never render a 'Put all away' button",
      );

      // Account-safety row starts collapsed with Put away disabled and full text hidden
      const secRow = dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-sec-1")[0] as FakeNode;
      assert.ok(secRow !== undefined);
      assert.equal(
        dom.textOf(secRow).includes('device "studio"'),
        false,
        "account-safety full text must stay hidden until explicitly opened",
      );
      const secDismissBefore = dom.findAll(secRow, (n) =>
        n.className.includes("hn-dismiss-btn"),
      )[0] as FakeNode;
      assert.equal(secDismissBefore.disabled, true, "Put away disabled before opening");
      secDismissBefore.click();
      await flush();
      assert.equal(calls.filter((c) => c.op === "notice.dismiss").length, 0);

      // Clicking "Open to read" reveals full text AND not_you beside it, and enables Put away
      const openBtn = dom.findAll(secRow, (n) =>
        n.className.includes("hn-open-btn"),
      )[0] as FakeNode;
      openBtn.click();
      const secRowOpen = dom.findAll(
        top,
        (n) => n.dataset["noticeId"] === "nid-sec-1",
      )[0] as FakeNode;
      const openText = dom.textOf(secRowOpen);
      assert.ok(openText.includes('device "studio" was registered on your account'));
      assert.ok(openText.includes("batolin device revoke <name>"));
      const notYouAside = dom.findAll(secRowOpen, (n) => n.className === "hn-not-you")[0];
      assert.ok(notYouAside !== undefined, "not_you advice must appear beside the opened text");

      const secDismissAfter = dom.findAll(secRowOpen, (n) =>
        n.className.includes("hn-dismiss-btn"),
      )[0] as FakeNode;
      assert.equal(secDismissAfter.disabled, false, "Put away enabled after opening");
      secDismissAfter.click();
      await flush();

      // Dismiss sends strictly { ids: ["nid-sec-1"] } — by id, NEVER seq (99)
      const dismissCalls = calls.filter((c) => c.op === "notice.dismiss");
      assert.deepEqual(dismissCalls, [{ op: "notice.dismiss", params: { ids: ["nid-sec-1"] } }]);
      assert.equal(dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-sec-1").length, 0);
      assert.equal(dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-info-2").length, 1);

      // Regular notice can be put away directly, leaving waiting === 0 and hiding top banner
      const infoRow = dom.findAll(
        top,
        (n) => n.dataset["noticeId"] === "nid-info-2",
      )[0] as FakeNode;
      const infoDismiss = dom.findAll(infoRow, (n) =>
        n.className.includes("hn-dismiss-btn"),
      )[0] as FakeNode;
      assert.equal(infoDismiss.disabled, false);
      infoDismiss.click();
      await flush();
      assert.equal(top.hidden, true, "top banner hides once all waiting notices are put away");
      assert.deepEqual(
        calls.filter((c) => c.op === "notice.dismiss").map((c) => c.params),
        [{ ids: ["nid-sec-1"] }, { ids: ["nid-info-2"] }],
      );

      // Unrelated localRawStatus fields must remain completely intact
      assert.deepEqual(page.localRawStatus, {
        cloud: { mode: "lan" },
        current_line: "my-fleet",
        left_lines: [{ line: "other" }],
      });

      // Ops panel stays visible when supported (even with 0 waiting) and paginates 90d history
      const ops = dom.el("hub-notices-panel") as FakeNode;
      assert.equal(ops.hidden, false);
      const histToggle = dom.findAll(ops, (n) =>
        n.className.includes("hn-hist-toggle"),
      )[0] as FakeNode;
      histToggle.click();
      await flush();
      assert.ok(dom.textOf(ops).includes("lan:carol accepted your invitation"));
      assert.ok(dom.textOf(ops).includes("Shown "));

      const loadOlder = dom.findAll(ops, (n) => n.className.includes("hn-more-btn"))[0] as FakeNode;
      assert.ok(loadOlder !== undefined);
      loadOlder.click();
      await flush();
      assert.ok(dom.textOf(ops).includes('confirm key was registered for your device "laptop"'));
      assert.ok(dom.textOf(ops).includes("Put away "));
      assert.equal(receipts.length, 0);
    } finally {
      dom.restore();
    }
  });

  it("degrades silently on older local process or not_listed error without showing any section or error", async () => {
    const dom = installDom();
    try {
      const receipts: string[] = [];
      const ctrl = createHubNoticesController({
        page: { localRawStatus: {} },
        ask: async () => ({ ok: false, error: { code: "not_listed", message: "not listed" } }),
        topEl: () => dom.el("hub-notices") as never,
        opsEl: () => dom.el("hub-notices-panel") as never,
        showReceipt: (msg) => receipts.push(msg),
      });

      // Null summary (older local process)
      ctrl.applySummary(null, { initial: true });
      assert.equal(ctrl.isSupported(), false);
      assert.equal(dom.el("hub-notices")?.hidden, true);
      assert.equal(dom.el("hub-notices-panel")?.hidden, true);

      // Even if a summary arrived and notice.list replied not_listed -> silent hide, zero receipt
      ctrl.applySummary({ waiting: 1, rev: 1 });
      await flush();
      assert.equal(ctrl.isSupported(), false);
      assert.equal(dom.el("hub-notices")?.hidden, true);
      assert.equal(dom.el("hub-notices-panel")?.hidden, true);
      assert.deepEqual(receipts, []);
    } finally {
      dom.restore();
    }
  });

  it("keeps all notices (including account-safety) visible and shows an error when notice.dismiss returns not_allowed", async () => {
    const dom = installDom();
    try {
      const receipts: { msg: string; isError: boolean }[] = [];
      const waitingList = [
        {
          id: "nid-sec-1",
          seq: 99,
          action: "device.added",
          at: 1_760_000_200,
          said_at: null,
          put_away_at: null,
          text: 'device "studio" was registered on your account',
          of_own_account: true,
          not_you: "if this was not you, check your devices",
        },
        {
          id: "nid-info-2",
          seq: 98,
          action: "collaborator.left",
          at: 1_760_000_100,
          said_at: null,
          put_away_at: null,
          text: 'lan:bob left your line "team"',
          of_own_account: false,
          not_you: null,
        },
      ];
      const ctrl = createHubNoticesController({
        page: { localRawStatus: { cloud: { mode: "lan" } } },
        ask: async (op) => {
          if (op === "notice.list")
            return { ok: true, result: { notices: waitingList, next: null } };
          if (op === "notice.dismiss") {
            return { ok: false, error: { code: "not_allowed", message: "operator only" } };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
        topEl: () => dom.el("hub-notices") as never,
        opsEl: () => dom.el("hub-notices-panel") as never,
        showReceipt: (msg, isError = false) => receipts.push({ msg, isError }),
      });

      ctrl.applySummary({ waiting: 2, rev: 1 }, { initial: true, reset: true });
      await flush();
      const top = dom.el("hub-notices") as FakeNode;
      (dom.findAll(top, (n) => n.className.includes("hn-list-toggle"))[0] as FakeNode).click();
      const secRow = dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-sec-1")[0] as FakeNode;
      (dom.findAll(secRow, (n) => n.className.includes("hn-open-btn"))[0] as FakeNode).click();

      const secRowOpen = dom.findAll(
        top,
        (n) => n.dataset["noticeId"] === "nid-sec-1",
      )[0] as FakeNode;
      const dismissBtn = dom.findAll(secRowOpen, (n) =>
        n.className.includes("hn-dismiss-btn"),
      )[0] as FakeNode;
      dismissBtn.click();
      await flush();

      assert.equal(ctrl.isSupported(), true, "refused dismissal must never hide hub notices");
      assert.equal(top.hidden, false);
      assert.equal(dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-sec-1").length, 1);
      assert.equal(dom.findAll(top, (n) => n.dataset["noticeId"] === "nid-info-2").length, 1);
      const secStillOpen = dom.findAll(
        top,
        (n) => n.dataset["noticeId"] === "nid-sec-1",
      )[0] as FakeNode;
      assert.equal(
        (dom.findAll(secStillOpen, (n) => n.className.includes("hn-dismiss-btn"))[0] as FakeNode)
          .disabled,
        false,
      );
      assert.deepEqual(receipts, [
        { msg: "Could not put notice away: operator only", isError: true },
      ]);
    } finally {
      dom.restore();
    }
  });

  it("ignores late lower-rev summaries until resetStream on reconnect", async () => {
    const dom = installDom();
    try {
      let listCalls = 0;
      let currentNotices = [
        {
          id: "n-a",
          action: "collaborator.left",
          at: 1_760_000_200,
          said_at: null,
          put_away_at: null,
          text: 'lan:bob left your line "team"',
          of_own_account: false,
          not_you: null,
        },
        {
          id: "n-b",
          action: "device.added",
          at: 1_760_000_100,
          said_at: null,
          put_away_at: null,
          text: 'device "studio" was registered on your account',
          of_own_account: true,
          not_you: "if this was not you, check your devices",
        },
      ];
      const ctrl = createHubNoticesController({
        page: { localRawStatus: { cloud: { mode: "lan" } } },
        ask: async (op) => {
          if (op === "notice.list") {
            listCalls += 1;
            return { ok: true, result: { notices: currentNotices, next: null } };
          }
          return { ok: true, result: {} };
        },
        topEl: () => dom.el("hub-notices") as never,
        opsEl: () => dom.el("hub-notices-panel") as never,
        showReceipt: () => {},
      });

      ctrl.applySummary({ waiting: 2, rev: 5 }, { initial: true, reset: true });
      await flush();
      assert.equal(ctrl.waitingCount(), 2);
      assert.equal(listCalls, 1);

      // Late stale summaries with smaller rev MUST be ignored (no count rollback, no refetch)
      ctrl.applySummary({ waiting: 1, rev: 3 });
      ctrl.applySummary({ waiting: 0, rev: 4 });
      await flush();
      assert.equal(ctrl.waitingCount(), 2);
      assert.equal(dom.el("hub-notices")?.hidden, false);
      assert.equal(listCalls, 1);

      // After disconnect -> reconnect, a restarted local process starting back at rev 0 takes effect
      ctrl.resetStream();
      currentNotices = currentNotices.slice(0, 1);
      ctrl.applySummary({ waiting: 1, rev: 0 }, { initial: true, reset: true });
      await flush();
      assert.equal(ctrl.waitingCount(), 1);
      assert.equal(listCalls, 2);
    } finally {
      dom.restore();
    }
  });

  it("supports true-close banner hiding to the top-right reopen pill without dismissing, and auto-resurfaces on new waiting notices", async () => {
    const dom = installDom();
    try {
      const dismissCalls: unknown[] = [];
      let currentNotices: Record<string, unknown>[] = [
        {
          id: "n-sec",
          action: "device.added",
          at: 1_760_000_200,
          said_at: null,
          put_away_at: null,
          text: 'device "studio" was registered on your account',
          of_own_account: true,
          not_you: "check your devices",
        },
      ];
      const ctrl = createHubNoticesController({
        page: { localRawStatus: { cloud: { mode: "lan" } } },
        ask: async (op, params) => {
          if (op === "notice.list") {
            return { ok: true, result: { notices: currentNotices, next: null } };
          }
          if (op === "notice.dismiss") {
            dismissCalls.push(params);
            return { ok: true, result: {} };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
        topEl: () => dom.el("hub-notices") as never,
        opsEl: () => dom.el("hub-notices-panel") as never,
        pillEl: () => dom.el("hub-notices-pill") as never,
        showReceipt: () => {},
      });

      ctrl.applySummary({ waiting: 1, rev: 1 }, { initial: true, reset: true });
      await flush();

      const top = dom.el("hub-notices") as FakeNode;
      const pill = dom.el("hub-notices-pill") as FakeNode;
      assert.equal(top.hidden, false);
      assert.equal(pill.hidden, true, "reopen pill stays hidden while floating banner is visible");

      // Closing the collapsed pill hides #hub-notices and reveals #hub-notices-pill without calling notice.dismiss
      const pillClose = dom.findAll(top, (n) =>
        n.className.includes("hn-pill-close"),
      )[0] as FakeNode;
      assert.ok(pillClose !== undefined, "collapsed pill must expose close button");
      pillClose.click();
      assert.equal(top.hidden, true, "clicking × on collapsed pill hides floating banner");
      assert.equal(pill.hidden, false, "top-right reopen pill appears when banner is closed");
      assert.equal(dom.textOf(pill).trim(), "1", "reopen pill must visibly show waiting count");
      assert.equal(
        pill.classList.contains("is-warn"),
        true,
        "reopen pill must visibly distinguish account-safety notices",
      );
      assert.equal(pill.dataset["accountSafety"], "1");
      assert.equal(pill.dataset["waitingCount"], "1");
      assert.match(pill.attrs["aria-label"] ?? "", /account security.*1 waiting/i);
      assert.deepEqual(dismissCalls, [], "closing the banner must never call notice.dismiss");

      // Clicking the reopen pill brings the banner back expanded
      pill.click();
      assert.equal(top.hidden, false);
      assert.equal(pill.hidden, true);
      assert.equal(ctrl.isTopListOpen(), true);

      // Closing the expanded card also hides the banner cleanly back to the reopen pill
      const expandedClose = dom.findAll(top, (n) =>
        n.className.includes("hn-collapse-btn"),
      )[0] as FakeNode;
      assert.ok(expandedClose !== undefined);
      expandedClose.click();
      assert.equal(top.hidden, true);
      assert.equal(pill.hidden, false);
      assert.equal(dom.textOf(pill).trim(), "1");
      assert.deepEqual(dismissCalls, []);

      // A new notice arriving on a higher rev resurfaces the floating banner automatically
      currentNotices = [
        ...currentNotices,
        {
          id: "n-info",
          action: "collaborator.left",
          at: 1_760_000_300,
          said_at: null,
          put_away_at: null,
          text: 'lan:bob left your line "team"',
          of_own_account: false,
          not_you: null,
        },
      ];
      ctrl.applySummary({ waiting: 2, rev: 2 });
      await flush();
      assert.equal(top.hidden, false, "new waiting notice resurfaces floating banner");
      assert.equal(pill.hidden, true);

      // Closing with 2 notices waiting shows count "2" and still flags account safety
      (dom.findAll(top, (n) => n.className.includes("hn-pill-close"))[0] as FakeNode).click();
      assert.equal(pill.hidden, false);
      assert.equal(dom.textOf(pill).trim(), "2");
      assert.equal(pill.classList.contains("is-warn"), true);
      assert.equal(pill.dataset["accountSafety"], "1");

      // When only non-account-safety notices remain and banner is closed, pill shows count without warn state
      currentNotices = currentNotices.filter((n) => n["id"] === "n-info");
      ctrl.applySummary({ waiting: 1, rev: 3 });
      await flush();
      assert.equal(pill.hidden, false);
      assert.equal(dom.textOf(pill).trim(), "1");
      assert.equal(
        pill.classList.contains("is-warn"),
        false,
        "non-account-safety notices must not carry account-safety warning styling",
      );
      assert.equal(pill.dataset["accountSafety"], "0");
    } finally {
      dom.restore();
    }
  });
});
