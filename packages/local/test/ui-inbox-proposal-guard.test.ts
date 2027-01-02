import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmSummary } from "../src/cli/confirm-page.ts";
import { PROPOSAL_KINDS } from "../src/hub/proposals/proposals.ts";
import {
  classifyProposalConfirmability,
  createInboxSheetController,
  humanProposalKind,
  TERMINAL_ONLY_PROPOSAL_KINDS,
  UI_CONFIRMABLE_PROPOSAL_KINDS,
  UNKNOWN_PROPOSAL_UPGRADE_NOTE,
} from "../src/ui/page/inbox-sheet.js";
import { renderTriageDock } from "../src/ui/page/triage-dock.js";

type FakeEl = {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  name: string;
  autocomplete: string;
  placeholder: string;
  title: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  tabIndex: number;
  scrollTop: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  listeners: Record<
    string,
    ((ev: { preventDefault?: () => void; stopPropagation?: () => void }) => unknown)[]
  >;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  readonly firstChild: FakeEl | null;
  append: (...ns: FakeEl[]) => void;
  insertBefore: (n: FakeEl, ref: FakeEl | null) => FakeEl;
  remove: () => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (
    ev: string,
    fn: (e: { preventDefault?: () => void; stopPropagation?: () => void }) => unknown,
  ) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  focus: () => void;
  blur: () => void;
  contains: (other: FakeEl | null) => boolean;
  dispatch: (ev: string) => Promise<void>;
};

function installFakeDom(ids: string[]) {
  const byId = new Map<string, FakeEl>();
  let focusedEl: FakeEl | null = null;
  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const node: FakeEl = {
      tag,
      id,
      className: "",
      textContent: "",
      value: "",
      type: "",
      name: "",
      autocomplete: "",
      placeholder: "",
      title: "",
      hidden: false,
      disabled: false,
      checked: false,
      tabIndex: 0,
      scrollTop: 0,
      dataset: {},
      attrs: {},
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
      get firstChild() {
        return node.children[0] ?? null;
      },
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
        }
      },
      insertBefore: (n, ref) => {
        n.parentNode = node;
        const idx = ref === null ? -1 : node.children.indexOf(ref);
        if (idx === -1) node.children.push(n);
        else node.children.splice(idx, 0, n);
        return n;
      },
      remove: () => {
        if (node.parentNode !== null) {
          const i = node.parentNode.children.indexOf(node);
          if (i >= 0) node.parentNode.children.splice(i, 1);
          node.parentNode = null;
        }
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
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
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      focus: () => {
        focusedEl = node;
      },
      blur: () => {
        if (focusedEl === node) focusedEl = null;
      },
      contains: (other) => {
        if (other === null) return false;
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      dispatch: async (ev) => {
        for (const fn of node.listeners[ev] ?? []) {
          await fn({ preventDefault: () => {}, stopPropagation: () => {} });
        }
      },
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
    get activeElement() {
      return focusedEl;
    },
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
    setTimeout,
    clearTimeout,
  };
  g["HTMLElement"] = class {};
  g["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 1;
  };
  g["cancelAnimationFrame"] = () => {};

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    if (pred(root)) out.push(root);
    for (const c of root.children) out.push(...findAll(c, pred));
    return out;
  };

  const allText = (root: FakeEl): string => {
    const parts: string[] = [];
    const walk = (n: FakeEl) => {
      if (n.textContent) parts.push(n.textContent);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return parts.join(" ");
  };

  return {
    doc,
    el: (id: string) => {
      const n = byId.get(id);
      if (n === undefined) throw new Error(`missing fake element #${id}`);
      return n;
    },
    findAll,
    allText,
    focused: () => focusedEl,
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

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function makeProposalShow(
  overrides: Partial<{
    proposal_id: string;
    kind: string;
    may_confirm: boolean;
    target_here: boolean | null;
    rejoin: boolean | null;
    content_sha256: string;
    page: { title: string; widens: string[]; lines: string[] };
  }>,
) {
  return {
    proposal_id: overrides.proposal_id ?? "propGuardTest012345678",
    kind: overrides.kind ?? "line.paint",
    may_confirm: overrides.may_confirm ?? true,
    target_here: overrides.target_here ?? null,
    rejoin: overrides.rejoin ?? null,
    expires_at: Math.floor((Date.now() + 900_000) / 1000),
    content_sha256: overrides.content_sha256 ?? "A".repeat(43),
    page: overrides.page ?? {
      title:
        "Something this version of batolin does not know (line.paint) — do not confirm; upgrade batolin first",
      widens: [],
      lines: ['  colour: "blue"', "  Id propGuardTest012345678 (line.paint)"],
    },
  };
}

describe("batolin ui: #1304 unknown proposal kind & terminal-only confirm guard", () => {
  it("stays in lockstep with PROPOSAL_KINDS and confirmSummary, separating page-confirmable, terminal-only, and unknown kinds", () => {
    // No overlap between confirmable and terminal-only sets
    for (const kind of TERMINAL_ONLY_PROPOSAL_KINDS.keys()) {
      assert.equal(UI_CONFIRMABLE_PROPOSAL_KINDS.has(kind), false, `${kind} cannot be in both`);
    }

    // Every hub proposal kind with real words in confirmSummary must be known to the page
    // (either confirmable in page or explicitly terminal-only), and every kind without words
    // must be classified as unknown_kind.
    for (const kind of [
      ...PROPOSAL_KINDS,
      "line.paint",
      "constructor",
      "__proto__",
      "toString",
      "",
    ]) {
      const content = {
        v: 1,
        proposal_id: "P".repeat(22),
        kind,
        params: {},
        initiator: { user: "lan:alice", device: "D".repeat(43) },
        created: 1_700_000_000,
        exp: 1_700_000_900,
        origin: "lan",
      };
      const hasWords = !confirmSummary(content, "en").startsWith("Something this version");
      const guard = classifyProposalConfirmability(kind);
      assert.equal(
        guard.mode !== "unknown_kind",
        hasWords,
        `confirmability mismatch for kind=${JSON.stringify(kind)}`,
      );
    }

    assert.deepEqual(classifyProposalConfirmability("user.admit"), {
      mode: "terminal_only",
      reason: "admit",
      command: "batolin invite admit",
      summary:
        "Letting somebody in happens in a terminal, where their check code is compared: batolin invite admit",
    });
    assert.equal(classifyProposalConfirmability("user.add").mode, "terminal_only");
    assert.equal(classifyProposalConfirmability("user.reset").mode, "terminal_only");
    assert.equal(classifyProposalConfirmability("line.paint").mode, "unknown_kind");
    assert.equal(classifyProposalConfirmability("constructor").mode, "unknown_kind");
    assert.equal(classifyProposalConfirmability(null).mode, "unknown_kind");
    assert.equal(humanProposalKind("line.paint"), "Unknown proposal");
    assert.equal(humanProposalKind("user.admit"), "Admit collaborator");
    assert.equal(humanProposalKind("invite.open"), "Open seats");
    assert.equal(humanProposalKind(""), "Proposal");
  });

  it("hides Confirm and passphrase on open for an unknown proposal kind, tells the user to upgrade, blocks confirm submit, and keeps Reject working", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
      const history: unknown[] = [];
      const receipts: string[] = [];
      let currentDetail = makeProposalShow({ kind: "line.paint", may_confirm: true });

      const page = {
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
        decisionCtxExpanded: false,
        capabilities: { supportsPassphrase: true },
      };
      const ctrl = createInboxSheetController({
        page,
        el: dom.el as never,
        ask: (async (op: string, params?: Record<string, unknown>) => {
          calls.push({ op, params });
          if (op === "proposal.show") return { ok: true as const, result: currentDetail };
          if (op === "proposal.reject") return { ok: true as const, result: { state: "rejected" } };
          if (op === "proposal.confirm") {
            return {
              ok: false as const,
              error: { code: "not_allowed", message: "unknown kind" },
            };
          }
          return { ok: false as const, error: { code: "not_listed" } };
        }) as never,
        isOverlaySurface: false,
        captureFocusTarget: () => null,
        restoreFocusTarget: () => {},
        closeMenus: () => {},
        draw: () => {},
        renderOverlay: () => {},
        refreshInbox: async () => {},
        recordHistory: (e) => history.push(e),
        showReceipt: (m) => receipts.push(m),
        enterSeatAction: async () => {},
        openSeatDrawer: () => {},
        snoozeBlocker: () => {},
      });

      const sheet = dom.el("proposal-sheet");
      await ctrl.openProposalSheet(currentDetail.proposal_id);

      // Shows what there is of the proposal
      const text = dom.allText(sheet);
      assert.ok(text.includes("line.paint"), "must display unknown proposal kind");
      assert.ok(text.includes('colour: "blue"'), "must display proposal detail lines");
      assert.ok(text.includes(UNKNOWN_PROPOSAL_UPGRADE_NOTE), "must tell person to upgrade first");

      // Zero Confirm button and zero passphrase input on open
      assert.equal(dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1").length, 0);
      assert.equal(dom.doc.getElementById("prop-passphrase"), null);
      assert.equal(dom.findAll(sheet, (n) => n.tag === "input" && n.type === "password").length, 0);
      const guardBox = dom.findAll(
        sheet,
        (n) => n.dataset["propConfirmGuard"] === "unknown_kind",
      )[0];
      assert.ok(guardBox !== undefined);

      // Submitting the form directly cannot invoke proposal.confirm or proposal.reject
      const form = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(form !== undefined);
      await form.dispatch("submit");
      await flush();
      assert.equal(
        calls.some((c) => c.op === "proposal.confirm" || c.op === "proposal.reject"),
        false,
      );

      // First click on Reject reveals passphrase specifically for rejection
      const rejectBtn = dom
        .findAll(sheet, (n) => n.tag === "button")
        .find((n) => n.textContent === "Reject proposal");
      assert.ok(rejectBtn !== undefined);
      await rejectBtn.dispatch("click");
      const pass = dom.doc.getElementById("prop-passphrase");
      assert.ok(pass !== null, "passphrase field should appear after clicking Reject");
      assert.equal(pass.type, "password");
      assert.equal(pass.autocomplete, "off");
      assert.match(pass.placeholder, /reject/i);
      assert.equal(dom.focused(), pass);
      assert.equal(rejectBtn.textContent, "Confirm rejection");

      // Pressing Enter (form submit) submits proposal.reject, NEVER proposal.confirm
      pass.value = "reject-passphrase";
      await form.dispatch("submit");
      await flush();
      assert.equal(pass.value, "", "passphrase must be cleared immediately");
      assert.equal(
        calls.some((c) => c.op === "proposal.confirm"),
        false,
      );
      const rejCall = calls.find((c) => c.op === "proposal.reject");
      assert.ok(rejCall !== undefined);
      assert.equal(rejCall.params?.["proposal_id"], currentDetail.proposal_id);
      assert.equal(rejCall.params?.["content_sha256"], currentDetail.content_sha256);
      assert.equal(page.activeProposal, null);
      assert.equal(history.length, 1);
      assert.equal(receipts.length, 1);

      // Withdraw-only (may_confirm: false) unknown kind also keeps upgrade note + Withdraw flow
      calls.length = 0;
      currentDetail = makeProposalShow({ kind: "line.paint", may_confirm: false });
      await ctrl.openProposalSheet(currentDetail.proposal_id);
      assert.equal(dom.doc.getElementById("prop-passphrase"), null);
      const withdrawBtn = dom
        .findAll(sheet, (n) => n.tag === "button")
        .find((n) => n.textContent === "Withdraw proposal");
      assert.ok(withdrawBtn !== undefined);
      await withdrawBtn.dispatch("click");
      assert.equal(withdrawBtn.textContent, "Confirm withdrawal");
      const passW = dom.doc.getElementById("prop-passphrase");
      assert.ok(passW !== null);
      passW.value = "withdraw-passphrase";
      await withdrawBtn.dispatch("click");
      await flush();
      assert.equal(calls.slice(-1)[0]?.op, "proposal.reject");
    } finally {
      dom.restore();
    }
  });

  it("guides user.admit, user.add, and user.reset to the terminal without Confirm or confirm passphrase, while keeping Reject working", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      const cases = [
        {
          kind: "user.admit",
          expectedCmd: "batolin invite admit",
          title: 'Let "bob" join line "team-line"',
        },
        {
          kind: "user.add",
          expectedCmd: "batolin confirm",
          title: "Add account lan:bob",
        },
        {
          kind: "user.reset",
          expectedCmd: "batolin confirm",
          title: "Reset account lan:bob",
        },
      ] as const;

      for (const tc of cases) {
        const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
        const detail = makeProposalShow({
          proposal_id: `prop${tc.kind.replace(".", "")}0123456789`.slice(0, 22),
          kind: tc.kind,
          may_confirm: true,
          page: {
            title: tc.title,
            widens: [],
            lines: ["  check code: 1234-5678"],
          },
        });
        const page = {
          activeProposal: null,
          activeJoin: null,
          activeDecision: null,
          decisionCtxExpanded: false,
          capabilities: { supportsPassphrase: true },
        };
        const ctrl = createInboxSheetController({
          page,
          el: dom.el as never,
          ask: (async (op: string, params?: Record<string, unknown>) => {
            calls.push({ op, params });
            if (op === "proposal.show") return { ok: true as const, result: detail };
            if (op === "proposal.reject")
              return { ok: true as const, result: { state: "rejected" } };
            return { ok: false as const, error: { code: "not_allowed" } };
          }) as never,
          isOverlaySurface: false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          draw: () => {},
          renderOverlay: () => {},
          refreshInbox: async () => {},
          recordHistory: () => {},
          showReceipt: () => {},
          enterSeatAction: async () => {},
          openSeatDrawer: () => {},
          snoozeBlocker: () => {},
        });

        const sheet = dom.el("proposal-sheet");
        await ctrl.openProposalSheet(detail.proposal_id);

        assert.equal(
          dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1").length,
          0,
          `${tc.kind}: Confirm button must not render`,
        );
        assert.equal(
          dom.doc.getElementById("prop-passphrase"),
          null,
          `${tc.kind}: passphrase must not render on open`,
        );
        const guardBox = dom.findAll(
          sheet,
          (n) => n.dataset["propConfirmGuard"] === "terminal_only",
        )[0];
        assert.ok(guardBox !== undefined, `${tc.kind}: terminal_only guard box must render`);
        assert.ok(
          dom.allText(guardBox).includes(tc.expectedCmd),
          `${tc.kind}: must mention ${tc.expectedCmd}`,
        );

        // Reject still completes cleanly
        const rejectBtn = dom
          .findAll(sheet, (n) => n.tag === "button")
          .find((n) => n.textContent === "Reject proposal");
        assert.ok(rejectBtn !== undefined);
        await rejectBtn.dispatch("click");
        const pass = dom.doc.getElementById("prop-passphrase");
        assert.ok(pass !== null);
        pass.value = "secret-reject";
        await rejectBtn.dispatch("click");
        await flush();
        assert.equal(
          calls.some((c) => c.op === "proposal.confirm"),
          false,
        );
        assert.equal(calls.slice(-1)[0]?.op, "proposal.reject");
      }
    } finally {
      dom.restore();
    }
  });

  it("keeps all 15 known page-confirmable proposal kinds confirmable with Confirm + passphrase", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      for (const kind of UI_CONFIRMABLE_PROPOSAL_KINDS) {
        const calls: { op: string; params: Record<string, unknown> | undefined }[] = [];
        const detail = makeProposalShow({
          proposal_id: "propConfirmable0123456",
          kind,
          may_confirm: true,
          target_here: kind === "hub.handover" ? false : null,
          rejoin: kind === "device.approve" ? true : null,
          page: { title: `Confirm ${kind}`, widens: [], lines: ["  line detail"] },
        });
        const page = {
          activeProposal: null,
          activeJoin: null,
          activeDecision: null,
          decisionCtxExpanded: false,
          capabilities: { supportsPassphrase: true },
        };
        const ctrl = createInboxSheetController({
          page,
          el: dom.el as never,
          ask: (async (op: string, params?: Record<string, unknown>) => {
            calls.push({ op, params });
            if (op === "proposal.show") return { ok: true as const, result: detail };
            if (op === "proposal.confirm") {
              return { ok: true as const, result: { state: "confirmed" } };
            }
            return { ok: false as const, error: { code: "not_listed" } };
          }) as never,
          isOverlaySurface: false,
          captureFocusTarget: () => null,
          restoreFocusTarget: () => {},
          closeMenus: () => {},
          draw: () => {},
          renderOverlay: () => {},
          refreshInbox: async () => {},
          recordHistory: () => {},
          showReceipt: () => {},
          enterSeatAction: async () => {},
          openSeatDrawer: () => {},
          snoozeBlocker: () => {},
        });

        const sheet = dom.el("proposal-sheet");
        await ctrl.openProposalSheet(detail.proposal_id);
        assert.equal(
          dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1").length,
          1,
          `${kind}: Confirm button must render`,
        );
        const pass = dom.doc.getElementById("prop-passphrase");
        assert.ok(pass !== null && !pass.hidden && !pass.disabled, `${kind}: passphrase visible`);
        const form = dom.findAll(sheet, (n) => n.tag === "form")[0];
        assert.ok(form !== undefined);
        pass.value = "ok-secret";
        await form.dispatch("submit");
        await flush();
        assert.equal(
          calls.slice(-1)[0]?.op,
          "proposal.confirm",
          `${kind}: submits proposal.confirm`,
        );
      }
    } finally {
      dom.restore();
    }
  });

  it("labels unknown and terminal-only proposals honestly in triage-dock instead of 'Review & sign'", () => {
    const dom = installFakeDom(["triage-dock", "needs-pill"]);
    try {
      const exp = Date.now() + 600_000;
      renderTriageDock({
        doc: dom.doc as never,
        dockEl: dom.el("triage-dock") as never,
        needsPill: dom.el("needs-pill") as never,
        forYouPill: null,
        objects: new Map(),
        threads: new Map(),
        localDevice: "mac",
        me: "alice",
        localAccounts: [],
        adapters: [],
        archivedAlerts: new Set(),
        otherLineBlockers: [],
        inbox: {
          rev: 1,
          joins: [],
          proposals: [
            {
              proposal_id: "p_rules_01234567890123",
              kind: "line.rules",
              title: 'Change rules of "team-line"',
              created: new Date().toISOString(),
              created_ms: Date.now(),
              expires_at: new Date(exp).toISOString(),
              expires_at_ms: exp,
              may_confirm: true,
            },
            {
              proposal_id: "p_admit_01234567890123",
              kind: "user.admit",
              title: 'Let "bob" join line "team-line"',
              created: new Date().toISOString(),
              created_ms: Date.now(),
              expires_at: new Date(exp).toISOString(),
              expires_at_ms: exp,
              may_confirm: true,
            },
            {
              proposal_id: "p_paint_01234567890123",
              kind: "line.paint",
              title: "Something this version of batolin does not know (line.paint)",
              created: new Date().toISOString(),
              created_ms: Date.now(),
              expires_at: new Date(exp).toISOString(),
              expires_at_ms: exp,
              may_confirm: true,
            },
          ],
        },
        forYouSupported: false,
        forYouCounts: null,
        notDeliveredCount: 0,
        forYouElement: null,
        focusForYou: false,
        activeTab: "all",
        priorityOverrides: new Map(),
        triageOpen: true,
        suppressDock: false,
        activeIndex: 0,
        now: Date.now(),
        onToggleOpen: () => {},
        onSelectTab: () => {},
        onOpenProposal: () => {},
        onOpenJoin: () => {},
        onOpenDecision: () => {},
        onInspectSeat: () => {},
        onOpenThread: () => {},
        onEnterSeat: () => {},
        onClear: () => {},
        onJumpOtherLine: () => {},
      });

      const dock = dom.el("triage-dock");
      const cardFor = (pid: string) =>
        dom.findAll(dock, (n) => n.dataset["triageProposal"] === pid)[0];

      const rulesCard = cardFor("p_rules_01234567890123");
      const admitCard = cardFor("p_admit_01234567890123");
      const paintCard = cardFor("p_paint_01234567890123");
      assert.ok(rulesCard && admitCard && paintCard);

      assert.match(dom.allText(rulesCard), /Review & sign/);
      assert.match(dom.allText(rulesCard), /\bReview\b/);

      assert.match(dom.allText(admitCard), /Admit collaborator/);
      assert.match(dom.allText(admitCard), /Confirm in terminal/);
      assert.doesNotMatch(dom.allText(admitCard), /Review & sign/);

      assert.match(dom.allText(paintCard), /Unknown proposal/);
      assert.match(dom.allText(paintCard), /Upgrade to confirm/);
      assert.doesNotMatch(dom.allText(paintCard), /Review & sign/);
    } finally {
      dom.restore();
    }
  });
});
