import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { en as deviceApproveWords } from "../src/cli/words/device-approve.ts";
import {
  createInboxSheetController,
  DEVICE_APPROVE_OWNER_OPTIONS,
  DEVICE_APPROVE_SOMEBODY_ELSE_NOTE,
  fetchProposalDetail,
} from "../src/ui/page/inbox-sheet.js";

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
  append: (...ns: FakeEl[]) => void;
  replaceChildren: (...ns: FakeEl[]) => void;
  addEventListener: (
    ev: string,
    fn: (e: { preventDefault?: () => void; stopPropagation?: () => void }) => unknown,
  ) => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  focus: () => void;
  blur: () => void;
  contains: (other: FakeEl | null) => boolean;
  dispatch: (ev: string) => Promise<void>;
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
      append: (...ns) => {
        for (const n of ns) {
          n.parentNode = node;
          node.children.push(n);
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
      focus: () => {},
      blur: () => {},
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
  g["window"] = { matchMedia: () => ({ matches: true }) };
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

  const textOf = (root: FakeEl): string => {
    if (root.children.length === 0) return root.textContent;
    return `${root.textContent}${root.children.map(textOf).join("")}`;
  };

  return {
    doc,
    el: (id: string) => {
      const hit = doc.getElementById(id);
      if (hit === null) throw new Error(`missing fake element #${id}`);
      return hit;
    },
    findAll,
    textOf,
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

describe("batolin ui: #1132 approving a new computer asks whose it is", () => {
  it("keeps the three ownership answers and somebody-else guidance verbatim with the CLI words", () => {
    assert.deepEqual(
      DEVICE_APPROVE_OWNER_OPTIONS.map((o) => o.label),
      [deviceApproveWords.whose_mine, deviceApproveWords.whose_theirs, deviceApproveWords.whose_no],
    );
    assert.equal(DEVICE_APPROVE_SOMEBODY_ELSE_NOTE, deviceApproveWords.not_theirs);
  });

  it("normalizes proposal.show rejoin field as boolean or null", async () => {
    const SHA = "a".repeat(43);
    const makeAsk = (rejoin?: unknown) =>
      (async () => ({
        ok: true as const,
        result: {
          proposal_id: "p012345678901234567890",
          kind: "device.approve",
          may_confirm: true,
          target_here: null,
          ...(rejoin === undefined ? {} : { rejoin }),
          expires_at: 1_800_000_000,
          content_sha256: SHA,
          page: { title: "Approve", widens: [], lines: [] },
        },
      })) as never;

    const rFalse = await fetchProposalDetail(makeAsk(false), "p012345678901234567890");
    assert.equal(rFalse.ok, true);
    if (rFalse.ok) assert.equal(rFalse.detail.rejoin, false);

    const rTrue = await fetchProposalDetail(makeAsk(true), "p012345678901234567890");
    assert.equal(rTrue.ok, true);
    if (rTrue.ok) assert.equal(rTrue.detail.rejoin, true);

    const rMissing = await fetchProposalDetail(makeAsk(undefined), "p012345678901234567890");
    assert.equal(rMissing.ok, true);
    if (rMissing.ok) assert.equal(rMissing.detail.rejoin, null);
  });

  it("blocks approving a new computer until the first answer is chosen, shows somebody-else guidance, allows rejecting without approving, fails safe without rejoin, and skips the gate for rejoin", async () => {
    const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
    try {
      const SHA = "e".repeat(43);
      const calls: Array<{ op: string; params: Record<string, unknown> | undefined }> = [];
      let showReply: Record<string, unknown> = {
        proposal_id: "newDeviceProp012345678",
        kind: "device.approve",
        may_confirm: true,
        target_here: null,
        rejoin: false,
        expires_at: Math.floor(Date.now() / 1000) + 600,
        content_sha256: SHA,
        page: {
          title: 'Make the computer "laptop" one of yours',
          widens: [],
          lines: [
            "  Once approved, it is a computer of yours: it can take part in every line of yours.",
            "  check code: A7F2-91C4 (refuse if the device is not at hand)",
          ],
        },
      };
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
          if (op === "join.claim") {
            return { ok: true as const, result: { proposal_id: showReply["proposal_id"] } };
          }
          if (op === "proposal.show") {
            return { ok: true as const, result: showReply };
          }
          if (op === "proposal.confirm") {
            return { ok: true as const, result: { state: "confirmed" } };
          }
          if (op === "proposal.reject") {
            return { ok: true as const, result: { state: "rejected" } };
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

      // 1. New computer claimed from joins.list -> 3-choice gate before passphrase, 3rd option selected by default
      ctrl.openJoinSheet({
        index: 1,
        device_name: "laptop",
        address: "192.168.1.48",
        created: new Date().toISOString(),
        rejoin: false,
      });
      const claimBtn = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1")[0];
      assert.ok(claimBtn !== undefined);
      await claimBtn.dispatch("click");
      await flush();

      const gate = dom.doc.getElementById("prop-owner-gate");
      assert.ok(gate !== null, "new computer approval must render ownership gate");
      const radios = dom.findAll(gate, (n) => n.tag === "input" && n.type === "radio");
      const labels = dom.findAll(gate, (n) => n.tag === "label").map((l) => dom.textOf(l));
      assert.deepEqual(labels, [
        "The same, and it is mine",
        "It is somebody else's",
        "It is not the same, or I am not adding a computer",
      ]);
      assert.equal(radios.length, 3);
      assert.equal(radios[0]?.checked, false);
      assert.equal(radios[1]?.checked, false);
      assert.equal(radios[2]?.checked, true, "third option must be chosen initially");

      const pass = dom.doc.getElementById("prop-passphrase");
      const confirmBtn = dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1")[0];
      const form = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(pass !== null && confirmBtn !== undefined && form !== undefined);
      assert.equal(
        form.children.indexOf(gate) < form.children.indexOf(pass),
        true,
        "ownership question must appear before the passphrase",
      );
      assert.equal(pass.hidden, true);
      assert.equal(pass.disabled, true);
      assert.equal(confirmBtn.hidden, true);
      assert.equal(confirmBtn.disabled, true);

      // Even if a passphrase is injected and submit is dispatched, approving cannot be reached
      pass.value = "forced-secret";
      await form.dispatch("submit");
      await flush();
      assert.equal(
        calls.some((c) => c.op === "proposal.confirm"),
        false,
        "approving must not be reachable while the third option is selected",
      );

      // 2. Option 2 ("It is somebody else's") shows verbatim admin guidance and keeps approving unreachable
      const radioTheirs = radios[1];
      assert.ok(radioTheirs !== undefined);
      radioTheirs.checked = true;
      await radioTheirs.dispatch("change");
      const note = dom.doc.getElementById("prop-owner-note");
      assert.ok(note !== null && !note.hidden);
      assert.ok(
        dom.textOf(note).includes(deviceApproveWords.not_theirs),
        `missing verbatim somebody-else guidance: ${dom.textOf(note)}`,
      );
      assert.equal(pass.hidden, true);
      assert.equal(confirmBtn.hidden, true);
      assert.equal(confirmBtn.disabled, true);

      pass.value = "forced-secret-2";
      await form.dispatch("submit");
      await flush();
      assert.equal(
        calls.some((c) => c.op === "proposal.confirm"),
        false,
        "approving must not be reachable under the second option",
      );

      // Rejecting under option 2 reveals reject-only passphrase entry; form submit rejects and never confirms
      const rejectBtn = dom
        .findAll(sheet, (n) => n.tag === "button")
        .find((n) => n.textContent === "Reject request");
      assert.ok(rejectBtn !== undefined);
      await rejectBtn.dispatch("click");
      assert.equal(pass.hidden, false);
      assert.equal(pass.disabled, false);
      assert.equal(confirmBtn.hidden, true);
      assert.equal(confirmBtn.disabled, true);
      pass.value = "reject-secret";
      await form.dispatch("submit");
      await flush();
      assert.equal(calls.slice(-1)[0]?.op, "proposal.reject");
      assert.equal(
        calls.some((c) => c.op === "proposal.confirm"),
        false,
      );
      assert.equal(page.activeProposal, null);

      // 3. Direct open from proposals.list with `rejoin` absent (older backend) fails safe and asks
      calls.length = 0;
      const { rejoin: _omitted, ...legacyShow } = showReply;
      showReply = legacyShow;
      await ctrl.openProposalSheet("newDeviceProp012345678");
      const legacyGate = dom.doc.getElementById("prop-owner-gate");
      assert.ok(legacyGate !== null, "missing rejoin field on device.approve must fail safe");
      const legacyRadios = dom.findAll(legacyGate, (n) => n.tag === "input" && n.type === "radio");
      assert.equal(legacyRadios[2]?.checked, true);

      // Selecting option 1 unlocks passphrase + Approve; switching back clears passphrase and re-locks Approve
      const radioMine = legacyRadios[0];
      const radioTheirs2 = legacyRadios[1];
      const pass3 = dom.doc.getElementById("prop-passphrase");
      const confirmBtn3 = dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1")[0];
      const form3 = dom.findAll(sheet, (n) => n.tag === "form")[0];
      assert.ok(
        radioMine !== undefined &&
          radioTheirs2 !== undefined &&
          pass3 !== null &&
          confirmBtn3 !== undefined &&
          form3 !== undefined,
      );
      radioMine.checked = true;
      await radioMine.dispatch("change");
      assert.equal(pass3.hidden, false);
      assert.equal(pass3.disabled, false);
      assert.equal(confirmBtn3.hidden, false);
      assert.equal(confirmBtn3.disabled, false);
      pass3.value = "typed-before-switch";
      radioTheirs2.checked = true;
      await radioTheirs2.dispatch("change");
      assert.equal(pass3.value, "", "switching away from option 1 must clear typed passphrase");
      assert.equal(confirmBtn3.hidden, true);
      assert.equal(confirmBtn3.disabled, true);

      // Re-selecting option 1 approves cleanly
      radioMine.checked = true;
      await radioMine.dispatch("change");
      pass3.value = "approve-secret";
      await form3.dispatch("submit");
      await flush();
      assert.equal(pass3.value, "");
      assert.equal(calls.slice(-1)[0]?.op, "proposal.confirm");
      assert.equal(calls.slice(-1)[0]?.params?.["content_sha256"], SHA);
      assert.equal(page.activeProposal, null);

      // 4. Rejoining computer (`rejoin: true` from proposal.show OR claimed from rejoin join row) skips the gate
      calls.length = 0;
      showReply = {
        proposal_id: "rejoinDeviceProp012345",
        kind: "device.approve",
        may_confirm: true,
        target_here: null,
        rejoin: true,
        expires_at: Math.floor(Date.now() / 1000) + 600,
        content_sha256: SHA,
        page: {
          title: 'Let the computer "laptop" of lan:alice join the hub again',
          widens: [],
          lines: ["  check code: B8E1-44D2 (refuse if the device is not at hand)"],
        },
      };
      await ctrl.openProposalSheet("rejoinDeviceProp012345");
      assert.equal(dom.doc.getElementById("prop-owner-gate"), null);
      const rejoinPass = dom.doc.getElementById("prop-passphrase");
      const rejoinConfirm = dom.findAll(sheet, (n) => n.dataset["propConfirm"] === "1")[0];
      assert.ok(rejoinPass !== null && rejoinConfirm !== undefined);
      assert.equal(rejoinPass.hidden, false);
      assert.equal(rejoinConfirm.hidden, false);
      assert.equal(rejoinConfirm.disabled, false);

      // Older backend omitting `rejoin` on proposal.show still skips the gate when claimed from a rejoin join row
      const { rejoin: _omitted2, ...legacyRejoinShow } = showReply;
      showReply = legacyRejoinShow;
      ctrl.openJoinSheet({
        index: 2,
        device_name: "laptop",
        address: "192.168.1.48",
        created: new Date().toISOString(),
        rejoin: true,
      });
      const rejoinClaimBtn = dom.findAll(sheet, (n) => n.dataset["joinClaim"] === "1")[0];
      assert.ok(rejoinClaimBtn !== undefined);
      await rejoinClaimBtn.dispatch("click");
      await flush();
      assert.equal(dom.doc.getElementById("prop-owner-gate"), null);
    } finally {
      dom.restore();
    }
  });
});
