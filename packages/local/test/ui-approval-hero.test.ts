import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createInboxSheetController,
  humanProposalKind,
  parseProposalPageLines,
} from "../src/ui/page/inbox-sheet.js";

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
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  tabIndex: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeEl[];
  listeners: Record<string, ((e?: unknown) => unknown)[]>;
  classList: {
    set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  parentNode: FakeEl | null;
  append: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  remove: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (ev: string, fn: (e?: unknown) => unknown) => void;
  contains: (n: unknown) => boolean;
  focus: () => void;
  blur: () => void;
  dispatch: (ev: string, payload?: Record<string, unknown>) => Promise<void>;
};

function installFakeDom() {
  const prevDoc = (globalThis as Record<string, unknown>)["document"];
  const prevWin = (globalThis as Record<string, unknown>)["window"];
  const prevRaf = (globalThis as Record<string, unknown>)["requestAnimationFrame"];
  const prevCaf = (globalThis as Record<string, unknown>)["cancelAnimationFrame"];
  const prevHtmlEl = (globalThis as Record<string, unknown>)["HTMLElement"];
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
      hidden: false,
      disabled: false,
      checked: false,
      tabIndex: 0,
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
        contains: (c) => set.has(c) || node.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
        },
      },
      parentNode: null,
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
          if (n.id) byId.set(n.id, n);
        }
      },
      replaceChildren: (...ns) => {
        for (const prev of node.children) prev.parentNode = null;
        node.children = [];
        node.append(...ns);
      },
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      setAttribute: (k, v) => {
        node.attrs[k] = String(v);
        if (k === "class") node.className = String(v);
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      contains: (other) => {
        if (other === node) return true;
        return node.children.some((c) => c.contains(other));
      },
      focus: () => {},
      blur: () => {},
      dispatch: async (ev, payload = {}) => {
        const event = { preventDefault: () => {}, stopPropagation: () => {}, ...payload };
        for (const fn of node.listeners[ev] ?? []) await fn(event);
      },
    };
    return node;
  };

  const findAll = (root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  };

  for (const id of ["proposal-sheet", "proposal-backdrop"]) {
    const el = makeEl("div", id);
    el.hidden = true;
    byId.set(id, el);
  }
  const body = makeEl("body");
  const doc = {
    body,
    activeElement: null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => {
      const n = makeEl("#text");
      n.textContent = text;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
  };

  (globalThis as Record<string, unknown>)["document"] = doc;
  (globalThis as Record<string, unknown>)["window"] = {
    matchMedia: () => ({ matches: true }),
  };
  (globalThis as Record<string, unknown>)["HTMLElement"] = class {};
  (globalThis as Record<string, unknown>)["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 1;
  };
  (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = () => {};

  return {
    el: (id: string) => {
      const found = byId.get(id);
      if (found === undefined) throw new Error(`missing ${id}`);
      return found;
    },
    findAll,
    textOf: (root: FakeEl) =>
      findAll(root, () => true)
        .map((n) => n.textContent)
        .filter(Boolean)
        .join("\n"),
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>)["document"];
      else (globalThis as Record<string, unknown>)["document"] = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>)["window"];
      else (globalThis as Record<string, unknown>)["window"] = prevWin;
      if (prevRaf === undefined)
        delete (globalThis as Record<string, unknown>)["requestAnimationFrame"];
      else (globalThis as Record<string, unknown>)["requestAnimationFrame"] = prevRaf;
      if (prevCaf === undefined)
        delete (globalThis as Record<string, unknown>)["cancelAnimationFrame"];
      else (globalThis as Record<string, unknown>)["cancelAnimationFrame"] = prevCaf;
      if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>)["HTMLElement"];
      else (globalThis as Record<string, unknown>)["HTMLElement"] = prevHtmlEl;
    },
  };
}

describe("approval sheet check-code hero card, signed statement integrity, and LAN join clarity", () => {
  it("extracts check code and claimed device name while mapping proposal kinds to calm labels", () => {
    const parsed = parseProposalPageLines([
      "Check code: 7k4m-9p2q (must match the new computer)",
      "The name it gives itself:",
      "| studio-mac",
      "Its key: ed25519:abc123456789",
      "Adds this computer to your account.",
    ]);
    assert.deepEqual(parsed.checkCode, {
      code: "7K4M-9P2Q",
      note: "must match the new computer",
    });
    assert.equal(parsed.claimedName, "studio-mac");
    assert.deepEqual(parsed.summaryLines, ["Adds this computer to your account."]);
    assert.equal(parsed.techLines.length, 2);

    assert.equal(humanProposalKind("device.approve"), "Approve device");
    assert.equal(humanProposalKind("hub.handover"), "Hub handover");
    assert.equal(humanProposalKind("line.rules"), "Line rules");
    assert.equal(humanProposalKind("unknown.future"), "Unknown proposal");
    assert.equal(humanProposalKind(""), "Proposal");
  });

  it("renders prominent check-code hero card, keeps every signed line verbatim inside .prop-lines, and folds metadata into Technical details", async () => {
    const dom = installFakeDom();
    try {
      const page: Record<string, unknown> = {
        capabilities: { supportsPassphrase: true },
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
      };
      const signedLines = [
        "Check code: ABCD-1234 (compare on both screens)",
        "The name it gives itself:",
        "| studio-mac",
        "Its key: sha256:9988776655",
      ];
      const ctrl = createInboxSheetController({
        page,
        el: (id) => dom.el(id) as never,
        ask: async (op) => {
          if (op === "proposal.show") {
            return {
              ok: true,
              result: {
                proposal_id: "prop-hero-1",
                kind: "device.approve",
                may_confirm: true,
                expires_at: Math.floor(Date.now() / 1000) + 900,
                content_sha256: "deadbeef0123456789abcdef01234567",
                page: {
                  title: "Approve studio-mac",
                  widens: [],
                  lines: signedLines,
                },
              },
            };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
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

      await ctrl.openProposalSheet("prop-hero-1", { fromJoin: true });
      const sheet = dom.el("proposal-sheet");

      // Hero check-code card renders prominently alongside #1132 ownership gate on device.approve
      const codeCard = dom.findAll(sheet, (n) => n.className === "prop-code-card")[0];
      assert.ok(codeCard !== undefined, "expected .prop-code-card hero");
      const codeVal = dom.findAll(codeCard, (n) => n.className === "prop-verify-code")[0];
      assert.equal(codeVal?.textContent, "ABCD-1234");
      const ownerGate = dom.el("prop-owner-gate");
      assert.ok(ownerGate !== undefined, "expected #1132 #prop-owner-gate to coexist");
      const confirmBtn = dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1")[0];
      assert.equal(confirmBtn?.disabled, true, "confirm stays locked until ownership is confirmed");
      const mineRadio = dom.findAll(
        ownerGate,
        (n) => n.tag === "input" && n.type === "radio" && n.value === "mine",
      )[0];
      assert.ok(mineRadio !== undefined);
      mineRadio.checked = true;
      await mineRadio.dispatch("change");
      assert.equal(confirmBtn?.disabled, false, "selecting 'mine' unlocks confirm cleanly");

      // Every verbatim signed line remains inside .prop-lines (preserving hanging-indent security boundary)
      const propLines = dom.findAll(sheet, (n) => n.className === "prop-lines")[0];
      assert.ok(propLines !== undefined, "expected .prop-lines signed statement");
      const renderedLis = dom.findAll(propLines, (n) => n.tag === "li").map((n) => n.textContent);
      assert.deepEqual(renderedLis, signedLines);

      // Technical details disclosure holds kind, proposal ID, and full content_sha256
      const techDet = dom.findAll(
        sheet,
        (n) => n.tag === "details" && n.className === "prop-tech",
      )[0];
      assert.ok(techDet !== undefined, "expected collapsible .prop-tech details");
      const techText = dom.textOf(techDet);
      assert.ok(techText.includes("prop-hero-1"));
      assert.ok(techText.includes("deadbeef0123456789abcdef01234567"));
    } finally {
      dom.restore();
    }
  });

  it("renders LAN broadcast context and a non-destructive 'Not mine' close action on join requests", async () => {
    const dom = installFakeDom();
    try {
      const page: Record<string, unknown> = {
        capabilities: { supportsPassphrase: true },
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
      };
      const calls: string[] = [];
      const ctrl = createInboxSheetController({
        page,
        el: (id) => dom.el(id) as never,
        ask: async (op) => {
          calls.push(op);
          return { ok: true, result: {} };
        },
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

      ctrl.openJoinSheet({
        index: 2,
        device_name: "teammate-laptop",
        address: "192.168.1.44",
        rejoin: false,
        created: "2027-01-01T00:00:00Z",
      });

      const sheet = dom.el("proposal-sheet");
      assert.equal(sheet.hidden, false);
      const txt = dom.textOf(sheet);
      assert.ok(txt.includes("Sent to everyone on this LAN."));
      assert.ok(txt.includes('"teammate-laptop"'));

      const notMineBtn = dom.findAll(
        sheet,
        (n) => n.tag === "button" && n.textContent === "Not mine",
      )[0];
      assert.ok(notMineBtn !== undefined, "expected non-destructive Not mine close button");
      await notMineBtn.dispatch("click");
      assert.equal(sheet.hidden, true);
      assert.deepEqual(
        calls,
        [],
        "clicking Not mine must close without calling join.claim or join.reject",
      );
    } finally {
      dom.restore();
    }
  });

  it("never renders check-code hero card on non-device.approve proposals and preserves directional prop-widens warning", async () => {
    const dom = installFakeDom();
    try {
      const page: Record<string, unknown> = {
        capabilities: { supportsPassphrase: true },
        activeProposal: null,
        activeJoin: null,
        activeDecision: null,
      };
      const spoofedLines = [
        "Check code: FAKE-9999 (must not become a check-code hero)",
        "Rule note: allow @worker -> @lead",
      ];
      const widens = ["allow @dev -> @prod (now)", "open lan:bob -> @dev"];
      const ctrl = createInboxSheetController({
        page,
        el: (id) => dom.el(id) as never,
        ask: async (op) => {
          if (op === "proposal.show") {
            return {
              ok: true,
              result: {
                proposal_id: "prop-rules-1",
                kind: "line.rules",
                may_confirm: true,
                expires_at: Math.floor(Date.now() / 1000) + 900,
                content_sha256: "00112233445566778899aabbccddeeff",
                page: {
                  title: "Change rules on line prod",
                  widens,
                  lines: spoofedLines,
                },
              },
            };
          }
          return { ok: false, error: { code: "unknown_op" } };
        },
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

      await ctrl.openProposalSheet("prop-rules-1");
      const sheet = dom.el("proposal-sheet");

      // Non-device.approve proposals MUST NEVER draw .prop-code-card even if text matches check-code pattern
      assert.equal(
        dom.findAll(sheet, (n) => n.className === "prop-code-card").length,
        0,
        "must not render check-code hero card on line.rules proposals",
      );

      // Verbatim lines remain inside .prop-lines
      const propLines = dom.findAll(sheet, (n) => n.className === "prop-lines")[0];
      assert.ok(propLines !== undefined);
      assert.deepEqual(
        dom.findAll(propLines, (n) => n.tag === "li").map((n) => n.textContent),
        spoofedLines,
      );

      // prop-widens keeps directional warning that changes may widen access
      const widensHead = dom.findAll(sheet, (n) => n.className === "prop-widens-head")[0];
      assert.ok(widensHead !== undefined, "expected .prop-widens-head");
      const headText = dom.textOf(widensHead);
      assert.equal(headText, "Changes that may widen access (2) — review carefully");
    } finally {
      dom.restore();
    }
  });
});
