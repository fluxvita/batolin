import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatForeignSeatNote } from "../src/ui/page/capabilities.js";
import { buildDrawerReferenceItems, countOtherOwnSeats } from "../src/ui/page/drawer-compose.js";
import { collectOwnedSeatsAcrossLines } from "../src/ui/page/for-you.js";
import { inbox, isForeignSeat, shortUserHandle, territoryLayout } from "../src/ui/page/graph.js";
import { renderTerritoryCanvas } from "../src/ui/page/overview.js";
import { createSeatDrawerController } from "../src/ui/page/seat-drawer.js";
import { attentionItems, buildThreads } from "../src/ui/page/threads.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  autocomplete: string;
  placeholder: string;
  title: string;
  spellcheck: boolean;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  open: boolean;
  tabIndex: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  listeners: Record<string, ((ev: unknown) => unknown)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  style: Record<string, string>;
  appendChild: (n: FakeEl) => FakeEl;
  append: (...ns: FakeEl[]) => void;
  prepend: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  addEventListener: (ev: string, fn: (e: unknown) => unknown) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  focus: () => void;
  blur: () => void;
  contains: (other: FakeEl | null) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number };
};

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      value: "",
      type: "",
      autocomplete: "",
      placeholder: "",
      title: "",
      spellcheck: false,
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      tabIndex: 0,
      scrollTop: 0,
      clientWidth: 1120,
      clientHeight: 720,
      dataset: {},
      attrs: {},
      style: {},
      children: [],
      get childNodes() {
        return node.children;
      },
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
      parentNode: null,
      appendChild: (n) => {
        n.parentNode = node;
        node.children.push(n);
        return n;
      },
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      prepend: (...ns) => {
        for (const n of ns) n.parentNode = node;
        node.children.unshift(...ns);
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      remove: () => {
        if (node.parentNode !== null) {
          const idx = node.parentNode.children.indexOf(node);
          if (idx >= 0) node.parentNode.children.splice(idx, 1);
          node.parentNode = null;
        }
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      setAttribute: (k, v) => {
        node.attrs[k] = v;
        if (k === "id") node.id = v;
        if (k === "class") node.className = v;
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      focus: () => {},
      blur: () => {},
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 1120, height: 720, top: 0, left: 0 }),
    };
    return node;
  };

  for (const id of ids) byId.set(id, makeEl("div", id));

  const findById = (root: FakeEl, target: string): FakeEl | null => {
    if (root.id === target) return root;
    for (const c of root.children) {
      const hit = findById(c, target);
      if (hit !== null) return hit;
    }
    return null;
  };

  const doc = {
    body: makeEl("body"),
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => {
      const direct = byId.get(id);
      if (direct !== undefined) return direct;
      for (const root of byId.values()) {
        const hit = findById(root, id);
        if (hit !== null) return hit;
      }
      return null;
    },
  };

  const g = globalThis as unknown as Record<string, unknown>;
  const prevDoc = g["document"];
  const prevWin = g["window"];
  const prevRaf = g["requestAnimationFrame"];
  const prevCaf = g["cancelAnimationFrame"];
  const prevHtmlEl = g["HTMLElement"];
  g["document"] = doc;
  g["window"] = {
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 1;
  };
  g["cancelAnimationFrame"] = () => {};
  g["HTMLElement"] = class {};

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return out;
  };

  return {
    doc,
    el: (id: string) => {
      const hit = doc.getElementById(id);
      if (hit === null) throw new Error(`missing fake element #${id}`);
      return hit;
    },
    findAll,
    restore: () => {
      if (prevDoc === undefined) delete g["document"];
      else g["document"] = prevDoc;
      if (prevWin === undefined) delete g["window"];
      else g["window"] = prevWin;
      if (prevRaf === undefined) delete g["requestAnimationFrame"];
      else g["requestAnimationFrame"] = prevRaf;
      if (prevCaf === undefined) delete g["cancelAnimationFrame"];
      else g["cancelAnimationFrame"] = prevCaf;
      if (prevHtmlEl === undefined) delete g["HTMLElement"];
      else g["HTMLElement"] = prevHtmlEl;
    },
  };
}

describe("batolin ui: #1134 seat ownership attribution and unknown-owner guards", () => {
  it("treats explicit user: null off this computer strictly as foreign while keeping on-computer seats mine", () => {
    assert.equal(shortUserHandle("lan:alice"), "alice");
    assert.equal(shortUserHandle("unknown"), "unknown");
    assert.equal(
      isForeignSeat({ seat: "local-null", user: null, instance: "1" }, "lan:alice", "alice-mac"),
      false,
    );
    assert.equal(
      isForeignSeat(
        { seat: "local-same-dev", user: null, device_name: "alice-mac", instance: "1" },
        "lan:alice",
        "alice-mac",
      ),
      false,
    );
    assert.equal(
      isForeignSeat(
        {
          seat: "remote-null-off",
          user: null,
          device_name: null,
          remote_reason: "offline",
          instance: "1",
        },
        "lan:alice",
        "alice-mac",
      ),
      true,
      "user: null with remote_reason offline must be treated as foreign (owner unknown)",
    );
    assert.equal(
      isForeignSeat(
        { seat: "other-dev-null", user: null, device_name: "other-mac", instance: "1" },
        "lan:alice",
        "alice-mac",
      ),
      true,
      "user: null on another named computer must be treated as foreign",
    );
    assert.equal(
      isForeignSeat(
        { seat: "own-remote", user: "lan:alice", device_name: "alice-mini", remote_reason: null },
        "lan:alice",
        "alice-mac",
      ),
      false,
    );
    assert.equal(
      isForeignSeat(
        { seat: "bob-seat", user: "lan:bob", device_name: null, remote_reason: null },
        "lan:alice",
        "alice-mac",
      ),
      true,
    );
    assert.match(formatForeignSeatNote("lan:bob"), /"lan:bob"'s seat/);
    assert.match(formatForeignSeatNote(""), /owner is unknown/i);
  });

  it("excludes unknown-owner off-computer seats from Also send to, New message, inbox, threads, and Needs you", () => {
    const objs = new Map<string, Record<string, unknown>>([
      ["alice-dev", { seat: "alice-dev", user: "lan:alice", state: "idle", instance: "1" }],
      ["alice-qa", { seat: "alice-qa", user: "lan:alice", state: "idle", instance: "2" }],
      [
        "bob-seat",
        {
          seat: "bob-seat",
          user: "lan:bob",
          device_name: null,
          remote_reason: null,
          state: "blocked",
          waiting_for: "Approve bob command",
          instance: "3",
        },
      ],
      [
        "mystery-off",
        {
          seat: "mystery-off",
          user: null,
          device_name: null,
          remote_reason: "offline",
          state: "blocked",
          waiting_for: "Approve mystery command",
          instance: "4",
        },
      ],
    ]);

    assert.equal(countOtherOwnSeats(objs, "alice-dev", "lan:alice", "alice-mac"), 1);

    const pickerItems = buildDrawerReferenceItems({
      kind: "at",
      objects: objs,
      currentSeat: "alice-dev",
      seatLine: "team-line",
      me: "lan:alice",
      localDevice: "alice-mac",
      query: "",
      pickerOnly: true,
      cannotAnswer: null,
      extraTargets: new Set(),
    });
    assert.deepEqual(
      pickerItems.map((i) => i.seat),
      ["alice-qa"],
      "Also send to picker must exclude collaborator and unknown-owner off-computer seats",
    );

    const mentionItems = buildDrawerReferenceItems({
      kind: "at",
      objects: objs,
      currentSeat: "alice-dev",
      seatLine: "team-line",
      me: "lan:alice",
      localDevice: "alice-mac",
      query: "mystery",
      pickerOnly: false,
      cannotAnswer: null,
      extraTargets: new Set(),
    });
    assert.equal(mentionItems.length, 1);
    assert.match(mentionItems[0]?.sub ?? "", /owner unknown/);

    const owned = collectOwnedSeatsAcrossLines(
      new Map([["team-line", { objects: objs }]]),
      "team-line",
      objs,
      "lan:alice",
      "alice-mac",
    );
    assert.deepEqual(
      owned.map((s) => s.seat),
      ["alice-dev", "alice-qa"],
      "New message seat list must exclude collaborator and unknown-owner off-computer seats",
    );

    assert.deepEqual(inbox(objs.values(), "lan:alice", "alice-mac"), []);

    const threads = buildThreads(
      [
        {
          id: "m1",
          ts: "2027-01-01T00:00:00Z",
          subject: "seat.mystery-off",
          from: { kind: "person", name: "alice" },
          to: { kind: "seat", name: "mystery-off" },
          body: "Check status",
          reply_to: null,
          refs: [],
          mark: null,
        } as never,
      ],
      objs,
      { me: "lan:alice", localDevice: "alice-mac" },
    );
    assert.equal(
      [...threads.values()].some((t) => t.status === "needs_you"),
      false,
      "blocked unknown-owner seat must not mark thread as needs_you",
    );

    const items = attentionItems(objs, threads, "alice-mac", new Map(), [], {
      me: "lan:alice",
      skipPersonMessages: true,
    });
    assert.deepEqual(
      items.map((a) => a.seat),
      [],
      "attentionItems must exclude collaborator and unknown-owner off-computer seats",
    );
  });

  it("labels every seat owner by name on multi-person boards without mentioning invisible §6.2 seats, and enforces read-only unknown-owner Seat Drawer", async () => {
    const dom = installFakeDom([
      "territory-viewport",
      "territory-graph",
      "canvas-minimap",
      "canvas-tooltip",
      "canvas-meta",
      "account-rail",
      "line-badges",
      "ctrl-clear-focus",
      "ctrl-reset-pos",
      "seat-drawer",
      "drawer-backdrop",
      "drawer-host-ic",
      "drawer-seat-name",
      "drawer-seat-state",
      "drawer-seat-sub",
      "drawer-actions",
      "drawer-describe-sec",
      "drawer-health-sec",
      "drawer-question-sec",
      "drawer-bg-sec",
      "drawer-steps-sec",
      "drawer-steps",
      "drawer-result-sec",
      "drawer-detail",
      "drawer-ephemeral-sec",
      "drawer-queue",
      "drawer-queue-cnt",
      "drawer-compose-input",
      "drawer-compose-send",
      "drawer-compose-attach",
      "drawer-compose-also",
      "drawer-compose-now",
      "drawer-compose-turn",
      "drawer-compose-warn",
      "drawer-compose-perm-note",
      "drawer-compose-now-note",
      "drawer-compose-hint",
      "drawer-sent-list",
      "drawer-tx-notice",
      "drawer-tx-list",
      "drawer-tx-badge",
      "drawer-tx-scope",
      "drawer-tab-overview",
      "drawer-tab-transcript",
      "drawer-overview-pane",
      "drawer-transcript-pane",
      "drawer-tx-jump",
      "drawer-decision",
      "drawer-composer",
      "drawer-compose-status",
      "drawer-compose-chips",
      "drawer-compose-popover",
      "drawer-compose-reply-note",
      "drawer-compose-cannot-note",
      "drawer-compose-limit-note",
      "drawer-compose-now-opt",
      "drawer-compose-turn-opt",
      "drawer-compose-attach-in",
    ]);
    try {
      const objs = new Map<string, Record<string, unknown>>([
        ["alice-dev", { seat: "alice-dev", user: "lan:alice", state: "working", instance: "i1" }],
        [
          "bob-qa",
          {
            seat: "bob-qa",
            user: "lan:bob",
            device_name: null,
            remote_reason: null,
            state: "idle",
            instance: "i2",
          },
        ],
        [
          "mystery-off",
          {
            seat: "mystery-off",
            user: null,
            device_name: null,
            remote_reason: "offline",
            state: "stopped",
            instance: "i3",
          },
        ],
      ]);

      // Verify territoryLayout keeps inferred `me` from local named seat even when opts.me is "you"
      const layInferred = territoryLayout({
        objects: [...objs.values()],
        rules: { version: 3 },
        localDevice: "alice-mac",
        me: "you",
        width: 1120,
      });
      assert.equal(layInferred.team, true);
      assert.equal(
        layInferred.nodes.find((n) => n.name === "alice-dev")?.isForeign,
        false,
        "local named seat must stay own when me falls back to 'you'",
      );

      renderTerritoryCanvas({
        doc: dom.doc as never,
        viewportEl: dom.el("territory-viewport") as never,
        graphHost: dom.el("territory-graph") as never,
        minimapEl: dom.el("canvas-minimap") as never,
        tooltipEl: dom.el("canvas-tooltip") as never,
        metaEl: dom.el("canvas-meta") as never,
        accountRailEl: dom.el("account-rail") as never,
        lineBadgesEl: dom.el("line-badges") as never,
        clearFocusBtn: dom.el("ctrl-clear-focus") as never,
        resetPosBtn: dom.el("ctrl-reset-pos") as never,
        objects: objs,
        line: "team-line",
        lineRole: "owner",
        rules: { version: 3 },
        messages: new Map() as never,
        threads: new Map(),
        seenPairs: new Set(),
        localDevice: "alice-mac",
        me: "lan:alice",
        lens: "flow",
        permActor: "__person__",
        permDryVerdict: null,
        showRules: true,
        activeOnly: false,
        selectedSeat: null,
        selectedNodes: new Set(),
        highlightedThread: null,
        highlightAccount: null,
        expandedPools: new Set(),
        collabVisibility: new Map(),
        nodeOffsets: new Map(),
        renderRev: "r-1134-slice1",
        getCamera: () => ({ tx: 0, ty: 0, scale: 1 }),
        onPanToSvg: () => {},
        onInteractionChange: () => {},
        onOffsetsChanged: () => {},
        onSelectSeat: () => {},
        onClickOperator: () => {},
        onSelectPermActor: () => {},
        onInspectAirlock: () => {},
        onToggleNodeSelect: () => {},
        onPortConnect: () => {},
        onTogglePool: () => {},
        onToggleCollabVis: () => {},
        onHoverAccount: () => {},
        onClickAccount: () => {},
      });

      const graph = dom.el("territory-graph");
      const nodeText = (seatName: string) => {
        const n = dom.findAll(graph, (el) => el.attrs["data-seat"] === seatName)[0];
        assert.ok(n !== undefined, `missing node for ${seatName}`);
        return dom
          .findAll(n, () => true)
          .map((el) => el.textContent)
          .join(" ");
      };
      assert.match(
        nodeText("alice-dev"),
        /alice/,
        "own seat states owner name on multi-person line",
      );
      assert.match(nodeText("bob-qa"), /bob/, "collaborator seat states owner name on card");
      assert.equal(
        nodeText("bob-qa").includes("§6.2"),
        false,
        "cards must not mention invisible §6.2 seats",
      );
      assert.match(
        nodeText("mystery-off"),
        /owner unknown/i,
        "null-owner off-computer seat explicitly states owner unknown on card",
      );
      const fops = dom.findAll(
        graph,
        (el) => typeof el.attrs["data-foreign-operator"] === "string",
      );
      assert.deepEqual(fops.map((el) => el.attrs["data-foreign-operator"]).sort(), [
        "lan:bob",
        "unknown",
      ]);
      const unknownMedallion = fops.find((el) => el.attrs["data-foreign-operator"] === "unknown");
      assert.ok(
        unknownMedallion !== undefined && unknownMedallion.className.includes("is-unknown"),
      );
      assert.equal(
        dom
          .findAll(unknownMedallion, (el) => el.className === "t-fop-label")
          .map((el) => el.textContent)
          .join(""),
        "UNKNOWN",
      );

      // Seat Drawer read-only guards for unknown-owner off-computer seat + explicit Owner pills
      const pageState: Record<string, unknown> = {
        connected: true,
        line: "team-line",
        current: "team-line",
        me: "lan:alice",
        localDevice: "alice-mac",
        sessionListSupported: true,
        queueSeat: null,
        queueLine: null,
        queueTickets: { begin: () => 1, current: () => true },
        drawerTab: "overview",
        status: { objects: objs },
        allLines: new Map([
          ["team-line", { objects: objs, threads: new Map(), rules: { version: 3 } }],
        ]),
        cannotAnswerByLine: new Map(),
        rejectedMessages: new Map(),
        handedMessages: new Map(),
        threads: new Map(),
        messages: new Map(),
        rules: { version: 3 },
        transcriptId: null,
        transcriptSeat: null,
        transcriptEntries: [],
        transcriptError: null,
        transcriptFilter: "chat",
        nextId: 1,
        triageOpen: false,
        capabilities: { supportsApiV1: true },
        adapters: [],
        sendingUnavailableReason: null,
      };
      const drawerCtrl = createSeatDrawerController({
        page: pageState as never,
        el: (id: string) => dom.el(id) as never,
        ask: (async () => ({ ok: true, result: [] })) as never,
        sendWs: () => false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        copyText: () => {},
        showReceipt: () => {},
        recordHistory: () => {},
        draw: () => {},
        openRebindSeatSheet: () => {},
        openRemoveSeatSheet: () => {},
      });

      drawerCtrl.openSeatDrawer("mystery-off", { line: "team-line" });
      await new Promise((r) => setTimeout(r, 0));
      const ownerPill = dom.findAll(
        dom.el("drawer-health-sec"),
        (n) => typeof n.attrs["data-seat-owner"] === "string",
      )[0];
      assert.ok(ownerPill !== undefined);
      assert.equal(ownerPill.attrs["data-seat-owner"], "unknown");
      assert.match(
        dom
          .findAll(ownerPill, () => true)
          .map((n) => n.textContent)
          .join(" "),
        /Owner: unknown/i,
      );
      assert.equal(dom.el("drawer-describe-sec").hidden, true);
      const actionLabels = dom
        .findAll(dom.el("drawer-actions"), (n) => n.tag === "button")
        .map((n) => n.textContent);
      for (const forbidden of ["Start", "Stop", "Clear", "Change session", "Remove", "Enter"]) {
        assert.equal(
          actionLabels.some((lbl) => lbl.includes(forbidden)),
          false,
          `unknown-owner off-computer seat must not offer ${forbidden}`,
        );
      }
      assert.equal(dom.el("drawer-compose-input").disabled, true);
      assert.match(dom.el("drawer-compose-hint").textContent, /owner is unknown/i);

      // Named collaborator seat shows explicit Owner: lan:bob
      drawerCtrl.openSeatDrawer("bob-qa", { line: "team-line" });
      await new Promise((r) => setTimeout(r, 0));
      const bobPill = dom.findAll(
        dom.el("drawer-health-sec"),
        (n) => typeof n.attrs["data-seat-owner"] === "string",
      )[0];
      assert.ok(bobPill !== undefined);
      assert.equal(bobPill.attrs["data-seat-owner"], "lan:bob");
      assert.match(
        dom
          .findAll(bobPill, () => true)
          .map((n) => n.textContent)
          .join(" "),
        /Owner: lan:bob/,
      );

      // Own seat on multi-person line shows explicit Owner: lan:alice (you)
      drawerCtrl.openSeatDrawer("alice-dev", { line: "team-line" });
      await new Promise((r) => setTimeout(r, 0));
      const alicePill = dom.findAll(
        dom.el("drawer-health-sec"),
        (n) => typeof n.attrs["data-seat-owner"] === "string",
      )[0];
      assert.ok(alicePill !== undefined);
      assert.equal(alicePill.attrs["data-seat-owner"], "lan:alice");
      assert.match(
        dom
          .findAll(alicePill, () => true)
          .map((n) => n.textContent)
          .join(" "),
        /Owner: lan:alice \(you\)/,
      );

      drawerCtrl.closeDrawer();
    } finally {
      dom.restore();
    }
  });
});
