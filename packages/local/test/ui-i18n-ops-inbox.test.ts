import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage } from "../src/cli/confirm-page.ts";
import { en as deviceApproveEn, zh as deviceApproveZh } from "../src/cli/words/device-approve.ts";
import { uiAssets } from "../src/ui/assets.ts";
import { createHubNoticesController, hubNoticesHeading } from "../src/ui/page/hub-notices.js";
import { getLanguage, setLanguage } from "../src/ui/page/i18n.js";
import {
  createInboxSheetController,
  humanProposalKind,
  parseProposalPageLines,
} from "../src/ui/page/inbox-sheet.js";
import { createOpsViewController } from "../src/ui/page/ops-view.js";
import { createOverlayController, joinBlocker } from "../src/ui/page/overlay.js";
import {
  createDrawerStatsBlock,
  formatDrawerSeatStatsSummary,
  normalizeLogStats,
  renderOpsStatsView,
} from "../src/ui/page/stats-view.js";
import * as wordsChrome from "../src/ui/page/words-chrome.js";
import * as wordsOps from "../src/ui/page/words-ops.js";
import {
  createHoursController,
  formatHoursHeaderState,
  formatSeatClosedBanner,
  formatSeatClosedTooltip,
  formatSpanShort,
  normalizeHoursView,
  validateHoursSpans,
} from "../src/ui/page/work-hours.js";

// Slice 3 bilingual verification suite for `batolin ui` (Issue #1295, decision 0054 §3):
//   - Covers all 6 Slice 3 page modules in both English ("en") and Chinese ("zh"):
//     ops-view.js, stats-view.js, work-hours.js, inbox-sheet.js, hub-notices.js, overlay.js.
//   - Verifies live EN + ZH rendering across security confirmation Surfaces 1–4 (boot.js,
//     inbox-sheet.js including rejoin: true, hub-notices.js, ops-view.js) and asserts catalogue
//     parity with CLI security copy (`device-approve.ts`, `confirm-page.ts`).
//   - Surfaces 5–8 (`seat-drawer.js`, `seat-form.js`, `seat-rebind.js`, `same-seat.js`,
//     `drawer-compose.js`) belong to Slice 2 and remain untouched by this PR.

type FakeListener = (ev: Record<string, unknown>) => unknown;

interface FakeEl {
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
  selected: boolean;
  tabIndex: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  offsetLeft: number;
  offsetWidth: number;
  offsetHeight: number;
  scrollWidth: number;
  dataset: Record<string, string>;
  style: Record<string, unknown> & { setProperty: (k: string, v: string) => void };
  attrs: Record<string, string>;
  children: FakeEl[];
  readonly childNodes: FakeEl[];
  readonly lastElementChild: FakeEl | null;
  parentNode: FakeEl | null;
  readonly parentElement: FakeEl | null;
  nextSibling: FakeEl | null;
  listeners: Record<string, FakeListener[]>;
  classList: {
    set: Set<string>;
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => void;
  };
  append: (...ns: (FakeEl | string)[]) => void;
  appendChild: (n: FakeEl) => FakeEl;
  insertBefore: (n: FakeEl, ref: FakeEl | null) => FakeEl;
  replaceChildren: (...ns: (FakeEl | string)[]) => void;
  remove: () => void;
  addEventListener: (ev: string, fn: FakeListener) => void;
  getAttribute: (k: string) => string | null;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  contains: (other: unknown) => boolean;
  closest: (sel: string) => FakeEl | null;
  focus: () => void;
  blur: () => void;
  scrollIntoView: () => void;
  getBoundingClientRect: () => { width: number; height: number; left: number; top: number };
  querySelector: (sel: string) => FakeEl | null;
  querySelectorAll: (sel: string) => FakeEl[];
  click: () => void;
  dispatch: (ev: string, extra?: Record<string, unknown>) => Promise<void>;
}

function collectText(node: FakeEl): string {
  const own = node.textContent;
  const kids = node.children.map(collectText).filter(Boolean);
  return [own, ...kids].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

function findAll(root: FakeEl, pred: (n: FakeEl) => boolean): FakeEl[] {
  const out: FakeEl[] = [];
  const walk = (n: FakeEl) => {
    if (pred(n)) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function installFakeDom(ids: string[] = []) {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g["document"],
    window: g["window"],
    requestAnimationFrame: g["requestAnimationFrame"],
    cancelAnimationFrame: g["cancelAnimationFrame"],
    Element: g["Element"],
    HTMLElement: g["HTMLElement"],
    HTMLInputElement: g["HTMLInputElement"],
    HTMLButtonElement: g["HTMLButtonElement"],
    SVGElement: g["SVGElement"],
  };

  const byId = new Map<string, FakeEl>();

  const matchesSimple = (node: FakeEl, part: string): boolean => {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("#")) return node.id === trimmed.slice(1);
    const tagAttr = /^([a-z0-9-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/i.exec(trimmed);
    if (tagAttr !== null) {
      if (tagAttr[1] && node.tag.toLowerCase() !== tagAttr[1].toLowerCase()) return false;
      const got = node.getAttribute(tagAttr[2] ?? "");
      if (tagAttr[3] === undefined) return got !== null;
      return got === tagAttr[3];
    }
    if (trimmed.startsWith(".")) {
      return node.className.split(/\s+/).includes(trimmed.slice(1));
    }
    return node.tag.toLowerCase() === trimmed.toLowerCase();
  };

  const matchesAny = (node: FakeEl, selector: string): boolean =>
    selector.split(",").some((s) => matchesSimple(node, s.trim().split(/\s+/).pop() ?? ""));

  const makeEl = (tag: string, id = ""): FakeEl => {
    const set = new Set<string>();
    const styleObj: Record<string, unknown> & { setProperty: (k: string, v: string) => void } = {
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
    };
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
      get title() {
        return node.attrs["title"] ?? "";
      },
      set title(v: string) {
        node.attrs["title"] = v;
      },
      hidden: false,
      disabled: false,
      checked: false,
      selected: false,
      tabIndex: 0,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      offsetLeft: 0,
      offsetWidth: 0,
      offsetHeight: 0,
      scrollWidth: 0,
      dataset: {},
      style: styleObj,
      attrs: {},
      children: [],
      get childNodes() {
        return node.children;
      },
      get lastElementChild() {
        return node.children.length > 0 ? (node.children[node.children.length - 1] ?? null) : null;
      },
      parentNode: null,
      get parentElement() {
        return node.parentNode;
      },
      get nextSibling() {
        if (node.parentNode === null) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx >= 0 && idx + 1 < node.parentNode.children.length
          ? (node.parentNode.children[idx + 1] ?? null)
          : null;
      },
      listeners: {},
      classList: {
        set,
        add: (...cs) => {
          for (const c of cs) set.add(c);
          node.className = [...set].join(" ");
        },
        remove: (...cs) => {
          for (const c of cs) set.delete(c);
          node.className = [...set].join(" ");
        },
        contains: (c) => set.has(c) || node.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const on = force === undefined ? !set.has(c) : force;
          if (on) set.add(c);
          else set.delete(c);
          node.className = [...set].join(" ");
        },
      },
      append: (...ns) => {
        for (const item of ns) {
          const n =
            typeof item === "string" ? Object.assign(makeEl("#text"), { textContent: item }) : item;
          n.parentNode = node;
          node.children.push(n);
          if (n.id) byId.set(n.id, n);
        }
      },
      appendChild: (n) => {
        node.append(n);
        return n;
      },
      insertBefore: (n, ref) => {
        n.parentNode = node;
        const idx = ref !== null ? node.children.indexOf(ref) : -1;
        if (idx >= 0) node.children.splice(idx, 0, n);
        else node.children.push(n);
        if (n.id) byId.set(n.id, n);
        return n;
      },
      replaceChildren: (...ns) => {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        node.textContent = "";
        node.append(...ns);
      },
      remove: () => {
        if (node.parentNode === null) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener: (ev, fn) => {
        const list = node.listeners[ev] ?? [];
        list.push(fn);
        node.listeners[ev] = list;
      },
      getAttribute: (k) => {
        if (k === "id") return node.id || null;
        if (k === "class") return node.className || null;
        if (k === "placeholder") return node.placeholder || null;
        return node.attrs[k] ?? null;
      },
      setAttribute: (k, v) => {
        const str = String(v);
        node.attrs[k] = str;
        if (k === "id") {
          node.id = str;
          byId.set(str, node);
        } else if (k === "class") {
          node.className = str;
        } else if (k === "placeholder") {
          node.placeholder = str;
        }
      },
      removeAttribute: (k) => {
        delete node.attrs[k];
      },
      contains: (other) => {
        if (other === node) return true;
        for (const c of node.children) if (c.contains(other)) return true;
        return false;
      },
      closest: (sel) => {
        let cur: FakeEl | null = node;
        while (cur !== null) {
          if (matchesAny(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      focus: () => {},
      blur: () => {},
      scrollIntoView: () => {},
      getBoundingClientRect: () => ({ width: 200, height: 100, left: 0, top: 0 }),
      querySelector: (sel) => node.querySelectorAll(sel)[0] ?? null,
      querySelectorAll: (sel) => {
        const out: FakeEl[] = [];
        const walk = (n: FakeEl) => {
          for (const c of n.children) {
            if (matchesAny(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      click: () => {
        if (node.disabled) return;
        for (const fn of node.listeners["click"] ?? []) {
          void fn({ target: node, preventDefault() {}, stopPropagation() {} });
        }
      },
      dispatch: async (ev, extra = {}) => {
        for (const fn of node.listeners[ev] ?? []) {
          await fn({ target: node, preventDefault() {}, stopPropagation() {}, ...extra });
        }
      },
    };
    if (id) byId.set(id, node);
    return node;
  };

  const body = makeEl("body");
  const documentElement = makeEl("html");
  for (const id of ids) {
    const n = makeEl("div", id);
    body.append(n);
  }

  const fakeDoc = {
    body,
    documentElement,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    createTextNode: (text: string) => Object.assign(makeEl("#text"), { textContent: text }),
    getElementById: (id: string) => {
      const hit = byId.get(id);
      if (hit !== undefined) return hit;
      const found = findAll(body, (n) => n.id === id)[0];
      if (found !== undefined) {
        byId.set(id, found);
        return found;
      }
      return null;
    },
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
  };

  const fakeWin = {
    name: "",
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    screen: { availWidth: 1280, availHeight: 800 },
  };

  g["document"] = fakeDoc;
  g["window"] = fakeWin;
  g["requestAnimationFrame"] = (fn: () => void) => {
    fn();
    return 1;
  };
  g["cancelAnimationFrame"] = () => {};
  g["Element"] = Object;
  g["HTMLElement"] = Object;
  g["HTMLInputElement"] = Object;
  g["HTMLButtonElement"] = Object;
  g["SVGElement"] = Object;

  return {
    doc: fakeDoc,
    byId,
    el: (id: string): FakeEl => {
      let node = fakeDoc.getElementById(id);
      if (node === null) {
        node = makeEl("div", id);
        body.append(node);
      }
      return node;
    },
    restore: () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

function withLang<T>(lang: "en" | "zh", fn: () => T): T {
  const prev = getLanguage();
  setLanguage(lang);
  try {
    return fn();
  } finally {
    setLanguage(prev);
  }
}

async function withLangAsync<T>(lang: "en" | "zh", fn: () => Promise<T>): Promise<T> {
  const prev = getLanguage();
  setLanguage(lang);
  try {
    return await fn();
  } finally {
    setLanguage(prev);
  }
}

describe("Slice 3 bilingual localization & security confirmation surfaces (#1295, 0054)", () => {
  it("Surface 1 (boot.js): pre-auth Service Worker tampering and session errors exist bilingually", () => {
    const bootKeys = [
      "boot.serviceWorker",
      "boot.noToken",
      "boot.refused",
      "boot.unreachable",
      "boot.forbidden",
    ] as const;
    for (const k of bootKeys) {
      const en = wordsChrome.t(k, {}, "en");
      const zh = wordsChrome.t(k, {}, "zh");
      assert.ok(en.length > 10, `${k} EN non-empty`);
      assert.match(zh, /\p{Script=Han}/u, `${k} ZH contains Han`);
      assert.match(zh, /batolin ui/, `${k} ZH preserves batolin ui command`);
    }
    const swZh = wordsChrome.t("boot.serviceWorker", {}, "zh");
    assert.match(swZh, /Service Worker/);
    assert.match(swZh, /从不注册/);
    assert.match(swZh, /篡改/);
    assert.match(swZh, /没有打开/);

    const bootJs = Buffer.from(uiAssets().get("boot.js")?.body ?? "").toString("utf8");
    assert.match(bootJs, /Service Worker/);
    assert.match(bootJs, /PROBLEM_TEXT/);
    const appJs = Buffer.from(uiAssets().get("app.js")?.body ?? "").toString("utf8");
    assert.match(appJs, /lang = "zh-CN"/);
    assert.match(appJs, /boot\.serviceWorker/);
  });

  it("Surface 2 (inbox-sheet.js): new device approval, rejoin: true, LAN join, hub.handover, and read-only question render bilingually", async () => {
    // 1. Verbatim parity between `words-ops.js` and CLI `device-approve.ts` for the 5 security prompts.
    assert.equal(wordsOps.t("inbox.ownerMine", {}, "en"), deviceApproveEn.whose_mine);
    assert.equal(wordsOps.t("inbox.ownerMine", {}, "zh"), deviceApproveZh.whose_mine[1]);
    assert.equal(wordsOps.t("inbox.ownerTheirs", {}, "en"), deviceApproveEn.whose_theirs);
    assert.equal(wordsOps.t("inbox.ownerTheirs", {}, "zh"), deviceApproveZh.whose_theirs[1]);
    assert.equal(wordsOps.t("inbox.ownerNo", {}, "en"), deviceApproveEn.whose_no);
    assert.equal(wordsOps.t("inbox.ownerNo", {}, "zh"), deviceApproveZh.whose_no[1]);
    assert.equal(wordsOps.t("inbox.ownerNotTheirsNote", {}, "en"), deviceApproveEn.not_theirs);
    assert.equal(wordsOps.t("inbox.ownerNotTheirsNote", {}, "zh"), deviceApproveZh.not_theirs[1]);
    assert.equal(wordsOps.t("inbox.verifyNewDevice", {}, "en"), deviceApproveEn.compare);
    assert.equal(wordsOps.t("inbox.verifyNewDevice", {}, "zh"), deviceApproveZh.compare[1]);

    // 2. Live DOM check for BOTH `rejoin: false` and `rejoin: true` device approvals in EN and ZH.
    for (const lang of ["en", "zh"] as const) {
      await withLangAsync(lang, async () => {
        const dom = installFakeDom(["proposal-sheet", "proposal-backdrop"]);
        try {
          const newDeviceProposal = {
            version: 1,
            kind: "device.approve",
            initiator: { user: "lan:alice" },
            created: 1_760_000_000,
            exp: 1_760_003_600,
            params: {
              device: "dev-key-111122223333",
              confirm_key: "ck-key-111122223333",
              check_code: "ABCD-EFGH-1234",
              device_name: "alice-studio",
            },
          };
          const rejoinProposal = {
            version: 1,
            kind: "device.approve",
            initiator: { user: "lan:alice" },
            created: 1_760_000_000,
            exp: 1_760_003_600,
            params: {
              rejoin: true,
              account: "lan:alice",
              device: "dev-key-999988887777",
              confirm_key: "ck-key-999988887777",
              check_code: "WXYZ-5678-9012",
              device_name: "alice-macbook",
            },
          };

          type AskResult =
            | { ok: true; result: unknown }
            | { ok: false; status?: number; error: { code: string; message?: string } };

          const makeCtrl = (
            askImpl: (
              op: string,
              params?: Record<string, unknown>,
              line?: string | null,
            ) => Promise<AskResult>,
            extraObjects: [string, Record<string, unknown>][] = [],
          ) => {
            const page = {
              activeProposal: null as Record<string, unknown> | null,
              activeJoin: null as Record<string, unknown> | null,
              activeDecision: null as Record<string, unknown> | null,
              capabilities: { supportsPassphrase: true },
              status: { objects: new Map(extraObjects) },
              allLines: new Map(),
              localRawStatus: { adapters: [] },
              localDevice: "mac-local",
              line: "team",
              me: "lan:alice",
              decisionCtxExpanded: false,
            };
            const ctrl = createInboxSheetController({
              page,
              el: (id: string) => dom.el(id) as never,
              ask: askImpl,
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
            return { page, ctrl };
          };

          // (a) New device approval (rejoin: false) — verifies 3-segment check code & parenthetical note
          const enOrZhNewLines = confirmPage(newDeviceProposal, lang);
          const parsedNew = parseProposalPageLines(enOrZhNewLines.slice(1));
          assert.equal(parsedNew.checkCode?.code, "ABCD-EFGH-1234");
          assert.match(
            parsedNew.checkCode?.note ?? "",
            lang === "zh" ? /那台电脑不在手边，就不要批准/ : /refuse if the device is not at hand/,
            `${lang}: check code parenthetical note captured cleanly`,
          );
          let showCalls = 0;
          const { ctrl: ctrlNew } = makeCtrl(async (op) => {
            if (op === "proposal.show") {
              showCalls += 1;
              return {
                ok: true,
                result: {
                  proposal_id: "prop-new-1",
                  kind: "device.approve",
                  content_sha256: `sha-new-${showCalls}`,
                  may_confirm: true,
                  rejoin: false,
                  page: {
                    title: enOrZhNewLines[0] ?? "Approve device",
                    widens: [],
                    lines: enOrZhNewLines.slice(1),
                  },
                },
              };
            }
            if (op === "proposal.confirm") {
              return { ok: false, error: { code: "content_changed", message: "changed" } };
            }
            return { ok: true, result: {} };
          });

          await ctrlNew.openProposalSheet("prop-new-1");

          const sheetEl = dom.el("proposal-sheet");
          const sheetText = collectText(sheetEl);
          assert.match(sheetText, /ABCD-EFGH-1234/, `${lang}: hero check code shown`);
          assert.match(sheetText, /alice-studio/, `${lang}: claimed device name shown`);
          if (lang === "zh") {
            assert.match(sheetText, /核对码 · 请与新电脑屏幕逐位比对/);
            assert.doesNotMatch(
              sheetText,
              /。\./,
              "no trailing ASCII period after Chinese check-code note",
            );
            assert.match(sheetText, /一样，是我自己的电脑/);
            assert.match(sheetText, /是同事或别人的电脑/);
            assert.match(sheetText, /不一样，或者我没有在加电脑/);
            assert.match(sheetText, /确认并签名/);
          } else {
            assert.match(sheetText, /Check code · compare with the new device screen/);
            assert.match(sheetText, /The same, and it is mine/);
            assert.match(sheetText, /Confirm & sign/);
          }

          // Clicking "theirs" shows localized guidance and keeps Confirm disabled.
          const radios = findAll(sheetEl, (n) => n.tag === "input" && n.type === "radio");
          assert.equal(radios.length, 3);
          const theirsRadio = radios[1];
          assert.ok(theirsRadio);
          theirsRadio.checked = true;
          await theirsRadio.dispatch("change");
          const afterTheirs = collectText(sheetEl);
          assert.match(
            afterTheirs,
            lang === "zh" ? /batolin hub user add <名字>/ : /batolin hub user add <name>/,
          );
          const confirmBtn = findAll(
            sheetEl,
            (n) => n.tag === "button" && n.dataset["propConfirm"] === "1",
          )[0];
          assert.equal(confirmBtn?.disabled, true, `${lang}: confirm stays disabled on theirs`);

          // Selecting "mine" enables Confirm & sets single-use passphrase placeholder.
          const mineRadio = radios[0];
          assert.ok(mineRadio);
          mineRadio.checked = true;
          await mineRadio.dispatch("change");
          const passInp = findAll(sheetEl, (n) => n.tag === "input" && n.type === "password")[0];
          assert.ok(passInp);
          assert.match(
            passInp.placeholder,
            lang === "zh"
              ? /batolin 口令（仅用一次，用完立即清除）/
              : /local passphrase \(used once, cleared immediately\)/,
          );
          assert.equal(confirmBtn?.disabled, false);

          // Submitting with `content_changed` reloads latest version with localized banner.
          passInp.value = "test-passphrase";
          const formEl = findAll(sheetEl, (n) => n.tag === "form")[0];
          assert.ok(formEl);
          await formEl.dispatch("submit");
          await new Promise((r) => setTimeout(r, 10));
          const changedText = collectText(sheetEl);
          assert.match(
            changedText,
            lang === "zh"
              ? /提案内容已变动（content_changed）。什么都没有签名/
              : /Proposal content changed \(content_changed\)\. Nothing was signed/,
          );

          // (b) Rejoin device approval (`rejoin: true` — preserves `known_name` + 3-segment check code & note)
          const rejoinLines = confirmPage(rejoinProposal, lang);
          const parsedRejoin = parseProposalPageLines(rejoinLines.slice(1));
          assert.equal(parsedRejoin.checkCode?.code, "WXYZ-5678-9012");
          assert.match(
            parsedRejoin.checkCode?.note ?? "",
            lang === "zh" ? /那台电脑不在手边，就不要批准/ : /refuse if the device is not at hand/,
            `${lang}: rejoin check code parenthetical note captured cleanly`,
          );
          assert.ok(
            parsedRejoin.summaryLines.some((l) =>
              lang === "zh" ? l.includes("它现在的名字：") : l.includes("the name it goes by:"),
            ),
            `${lang}: rejoin summaryLines retains known_name label`,
          );

          const { ctrl: ctrlRejoin } = makeCtrl(async (op) => {
            if (op === "proposal.show") {
              return {
                ok: true,
                result: {
                  proposal_id: "prop-rejoin-1",
                  kind: "device.approve",
                  content_sha256: "sha-rejoin-1",
                  may_confirm: true,
                  rejoin: true,
                  page: {
                    title: rejoinLines[0] ?? "Approve device",
                    widens: [],
                    lines: rejoinLines.slice(1),
                  },
                },
              };
            }
            return { ok: true, result: {} };
          });
          await ctrlRejoin.openProposalSheet("prop-rejoin-1");
          const rejoinText = collectText(sheetEl);
          assert.match(rejoinText, /WXYZ-5678-9012/);
          assert.match(rejoinText, /alice-macbook/);
          assert.match(rejoinText, lang === "zh" ? /它现在的名字：/ : /the name it goes by:/);
          assert.match(
            rejoinText,
            lang === "zh"
              ? /签名前，请在两台电脑屏幕上比对下方的核对码/
              : /Compare the check code below on both screens before signing/,
          );

          // (c) LAN device join broadcast warning
          ctrlRejoin.openJoinSheet({
            index: 3,
            device_name: "teammate-mac",
            address: "192.168.1.42",
            rejoin: false,
            created: "2027-01-02T10:00:00Z",
          });
          const joinText = collectText(sheetEl);
          if (lang === "zh") {
            assert.match(joinText, /局域网里的所有人都会收到这条请求/);
            assert.match(joinText, /认领会绑到你的账号，拒绝会取消对方的申请/);
            assert.match(joinText, /认领为我的电脑/);
            assert.match(joinText, /不是我的/);
            assert.match(joinText, /拒绝加入/);
          } else {
            assert.match(joinText, /Sent to everyone on this LAN/);
            assert.match(joinText, /claiming locks it to your account/);
            assert.match(joinText, /Claim as my device/);
          }

          // (d) Hub handover: target_here = true (§8.1 same_user + hub.addresses) & target_here = null (fail-closed)
          const { ctrl: ctrlHandover } = makeCtrl(async (op) => {
            if (op === "proposal.show") {
              return {
                ok: true,
                result: {
                  proposal_id: "prop-ho-1",
                  kind: "hub.handover",
                  content_sha256: "sha-ho-1",
                  may_confirm: true,
                  target_here: true,
                  page: {
                    title: "Hand over hub",
                    widens: [],
                    lines: ["  Move hub to mac-local"],
                  },
                },
              };
            }
            if (op === "hub.addresses") {
              return {
                ok: true,
                result: [{ address: "192.168.1.10:4790", interface: "en0" }],
              };
            }
            return { ok: true, result: {} };
          });
          await ctrlHandover.openProposalSheet("prop-ho-1");
          const hoText = collectText(sheetEl);
          assert.match(hoText, /§8\.1/);
          assert.match(hoText, /same_user/);
          assert.match(hoText, /192\.168\.1\.10:4790/);
          assert.match(
            hoText,
            lang === "zh"
              ? /确认并接收中枢（hub\.accept）/
              : /Confirm & accept hub \(hub\.accept\)/,
          );

          // Fail-closed when target_here is omitted by an older UI process
          const { ctrl: ctrlFailClosed } = makeCtrl(async (op) => {
            if (op === "proposal.show") {
              return {
                ok: true,
                result: {
                  proposal_id: "prop-ho-2",
                  kind: "hub.handover",
                  content_sha256: "sha-ho-2",
                  may_confirm: true,
                  page: {
                    title: "Hand over hub",
                    widens: [],
                    lines: ["  Move hub"],
                  },
                },
              };
            }
            return { ok: true, result: {} };
          });
          await ctrlFailClosed.openProposalSheet("prop-ho-2");
          const fcText = collectText(sheetEl);
          assert.match(fcText, /target_here/);
          assert.match(fcText, /batolin confirm \/ batolin hub accept/);

          // (e) Read-only seat question sheet (host prompt + foreign seat)
          const { ctrl: ctrlQuestion } = makeCtrl(
            async () => ({ ok: true, result: {} }),
            [["bob-seat", { seat: "bob-seat", user: "lan:bob", device_name: "bob-mac" }]],
          );
          ctrlQuestion.openDecisionSheet({
            key: "q|team|lead|1",
            line: "team",
            seat: "lead",
            priority: "P1",
            title: "Pick deploy window",
            detail: "Choose a deployment slot",
            question: {
              kind: "permission",
              tool: null,
              toolUseId: null,
              title: "Pick deploy window",
              text: "Choose a deployment slot",
              detail: null,
              priority: "P1",
              ref: null,
              url: null,
              options: ["Tonight", "Tomorrow"],
              optionItems: [
                { id: "o1", label: "Tonight", desc: "", recommended: true },
                { id: "o2", label: "Tomorrow", desc: "", recommended: false },
              ],
            },
          });
          const qText = collectText(sheetEl);
          if (lang === "zh") {
            assert.match(qText, /选项（只读）/);
            assert.match(qText, /推荐/);
            assert.match(qText, /请直接在宿主会话窗口里回答这个提示/);
            assert.match(qText, /暂缓 15m/);
            assert.match(qText, /查看席位详情/);
          } else {
            assert.match(qText, /Options \(read-only\)/);
            assert.match(qText, /Recommended/);
            assert.match(qText, /Answer this prompt directly in the host session window/);
            assert.match(qText, /Snooze 15m/);
            assert.match(qText, /View seat details/);
          }

          ctrlQuestion.openDecisionSheet({
            key: "q|team|bob-seat|2",
            line: "team",
            seat: "bob-seat",
            priority: "P1",
            title: "Foreign seat prompt",
            detail: "Foreign detail",
            question: {
              kind: "question",
              tool: null,
              toolUseId: null,
              title: "Foreign seat prompt",
              text: "Foreign detail",
              detail: null,
              priority: "P1",
              ref: null,
              url: null,
              options: [],
              optionItems: [],
            },
          });
          assert.match(
            collectText(sheetEl),
            lang === "zh"
              ? /这个席位属于其他人，你只能回答自己席位上的提示/
              : /This seat belongs to another user/,
          );

          assert.equal(
            humanProposalKind("device.approve"),
            lang === "zh" ? "批准电脑" : "Approve device",
          );
        } finally {
          dom.restore();
        }
      });
    }
  });

  it("Surface 3 (hub-notices.js): account security notice enforces expand-before-dismiss and shows If this was not you", async () => {
    for (const lang of ["en", "zh"] as const) {
      await withLangAsync(lang, async () => {
        const dom = installFakeDom(["hub-notices-bar", "hub-notices-btn", "ops-notices-panel"]);
        try {
          assert.equal(
            hubNoticesHeading({ mode: "cloud" }),
            lang === "zh" ? "云端的通知" : "Notices from the cloud",
          );
          assert.equal(
            hubNoticesHeading({ mode: "lan" }),
            lang === "zh" ? "中枢的通知" : "Notices from the hub",
          );
          const ctrl = createHubNoticesController({
            page: { localRawStatus: { cloud: { mode: "lan" } } },
            ask: async (op) => {
              if (op === "notice.list") {
                return {
                  ok: true,
                  result: {
                    notices: [
                      {
                        id: "sec-1",
                        action: "device.added",
                        of_own_account: true,
                        text: "A new device was approved for your account.",
                        not_you: "Run batolin device revoke right away.",
                        at: 1_760_000_000,
                      },
                    ],
                    next_before: null,
                  },
                };
              }
              return { ok: true, result: { ok: true } };
            },
            topEl: () => dom.el("hub-notices-bar") as never,
            opsEl: () => dom.el("ops-notices-panel") as never,
            pillEl: () => dom.el("hub-notices-btn") as never,
            showReceipt: () => {},
          });

          ctrl.applySummary({ rev: 1, waiting: 1 });
          await new Promise((r) => setTimeout(r, 10));

          // Compact toast pill initially shows localized account security summary
          const bar = dom.el("hub-notices-bar");
          const toastText = collectText(bar);
          assert.match(toastText, lang === "zh" ? /账号安全通知/ : /Account security notice/);

          // Click the toast trigger to open the full list
          const listToggle = findAll(
            bar,
            (n) => n.tag === "button" && n.className.includes("hn-list-toggle"),
          )[0];
          assert.ok(listToggle, `${lang}: list toggle button present`);
          listToggle.click();

          // Initially collapsed: Got it / 收起 must be disabled until Read / 阅读 is clicked.
          const collapsedText = collectText(bar);
          assert.match(collapsedText, lang === "zh" ? /账号安全/ : /Account security/);
          assert.match(
            collapsedText,
            lang === "zh"
              ? /点击展开阅读这条账号变动详情，阅读完整内容后才能收起。/
              : /Click to review this account change before dismissing\./,
          );
          const dismissBefore = findAll(
            bar,
            (n) => n.tag === "button" && n.className.includes("hn-dismiss-btn"),
          )[0];
          assert.equal(dismissBefore?.disabled, true, `${lang}: dismiss locked before reading`);
          assert.match(
            dismissBefore?.title ?? "",
            lang === "zh" ? /请先阅读完整的账号安全通知/ : /Read the full security notice first/,
          );

          // Expand to read full notice + "If this was not you"
          const readBtn = findAll(
            bar,
            (n) => n.tag === "button" && n.className.includes("hn-open-btn"),
          )[0];
          assert.ok(readBtn, `${lang}: Read / 阅读 button present`);
          assert.equal(readBtn.textContent, lang === "zh" ? "阅读" : "Read");
          readBtn.click();

          const expandedText = collectText(bar);
          assert.match(
            expandedText,
            lang === "zh" ? /如果这不是你本人操作/ : /If this was not you/,
          );
          assert.match(expandedText, /batolin device revoke/);
          const dismissAfter = findAll(
            bar,
            (n) => n.tag === "button" && n.className.includes("hn-dismiss-btn"),
          )[0];
          assert.equal(dismissAfter?.disabled, false, `${lang}: dismiss enabled after reading`);
          assert.match(collectText(dismissAfter), lang === "zh" ? /收起/ : /Got it/);

          // Ops panel summary localized
          const opsText = collectText(dom.el("ops-notices-panel"));
          assert.match(
            opsText,
            lang === "zh" ? /页面顶部有 1 条待读通知/ : /1 waiting notice is shown at the top/,
          );
        } finally {
          dom.restore();
        }
      });
    }
  });

  it("Surface 4 (ops-view.js): live vs draft rules widening, widens_unseen, file_changed, accounts & doctor", async () => {
    for (const lang of ["en", "zh"] as const) {
      await withLangAsync(lang, async () => {
        const dom = installFakeDom([
          "rules",
          "rules-verdict",
          "rules-edit-btn",
          "rules-check-btn",
          "rules-save-btn",
          "rules-cancel-btn",
          "accounts",
          "doctor",
        ]);
        try {
          const receipts: string[] = [];
          const page = {
            line: "team",
            rules: { source: "file", rules: { version: 1, names: ["orch"] }, defaulted: [] },
            lines: [{ line: "team", owner: "lan:alice" }],
            me: "lan:alice",
            localRawStatus: { accounts: [], remote_accounts: [], adapters: [] },
            rawAccountsList: [] as unknown[],
            doctorWarnings: [] as unknown[],
            logRows: [],
            rulesEditing: false,
            rulesEditText: "",
            rulesSourceHeading: "",
            rulesRawJson: '{"version":1}',
          };

          let checkMode: "live_widens" | "draft_widens" | "missing_fields" | "file_changed" =
            "live_widens";
          let writeMode: "widens_unseen" | "ok" = "widens_unseen";

          const ctrl = createOpsViewController({
            page,
            el: (id: string) => dom.el(id) as never,
            ask: async (op) => {
              if (op === "rules.read") {
                return { ok: true, result: { text: '{"version":1}', hash: "base-hash-1" } };
              }
              if (op === "rules.check") {
                if (checkMode === "file_changed") {
                  return { ok: false, error: { code: "file_changed", message: "changed" } };
                }
                if (checkMode === "missing_fields") {
                  return { ok: true, result: { ok: true, problems: [] } };
                }
                return {
                  ok: true,
                  result: {
                    ok: true,
                    problems: [],
                    widens: ["names: anyone may join"],
                    lines: ["other tweak"],
                    takes_effect: checkMode === "live_widens",
                    widens_sha256: "widens-sha-1",
                  },
                };
              }
              if (op === "rules.write") {
                if (writeMode === "widens_unseen") {
                  return { ok: false, error: { code: "widens_unseen", message: "unseen" } };
                }
                return { ok: true, result: { ok: true } };
              }
              if (op === "doctor") {
                return {
                  ok: true,
                  result: [
                    { level: "error", code: "e1", message: "err" },
                    { level: "warning", code: "w1", message: "warn" },
                    { level: "info", code: "i1", message: "info" },
                  ],
                };
              }
              return { ok: true, result: {} };
            },
            showError: () => {},
            showReceipt: (msg: string) => receipts.push(msg),
            draw: () => {},
          });

          await ctrl.startRulesEdit();
          const ed = dom.doc.getElementById("rules-editor-input");
          assert.ok(ed, `${lang}: rules textarea mounted`);
          ed.value = '{"version":1}';

          // 1. Live widening check verdict
          checkMode = "live_widens";
          await ctrl.checkCurrentRules();
          assert.equal(
            collectText(dom.el("rules-verdict")),
            lang === "zh" ? "通过 · 放宽 1 处（生效中）" : "OK · widens 1 (live)",
          );

          // 2. First save pauses and renders inline widening confirmation banner in #rules
          await ctrl.saveEditedRules();
          const rulesPanelText = collectText(dom.el("rules"));
          if (lang === "zh") {
            assert.match(rulesPanelText, /这些改动可能放宽权限，且保存后会立即生效/);
            assert.match(rulesPanelText, /其他改动：/);
            assert.equal(collectText(dom.el("rules-verdict")), "放宽 1 处权限；请核对后再次保存");
          } else {
            assert.match(
              rulesPanelText,
              /These changes may widen access and take effect immediately/,
            );
            assert.match(rulesPanelText, /Other changes:/);
            assert.equal(collectText(dom.el("rules-verdict")), "Widens 1; review and save again");
          }

          // 3. Second save encountering widens_unseen states nothing was written
          writeMode = "widens_unseen";
          await ctrl.saveEditedRules();
          assert.ok(
            receipts.some((r) =>
              lang === "zh"
                ? r.includes("未核对的权限放宽改动（widens_unseen），什么都没有写入")
                : r.includes("Unreviewed widening changes for team (widens_unseen)"),
            ),
            `${lang}: widens_unseen receipt shown`,
          );

          // 4. Draft widening verdict
          checkMode = "draft_widens";
          await ctrl.checkCurrentRules();
          assert.equal(
            collectText(dom.el("rules-verdict")),
            lang === "zh"
              ? "草稿（放宽 1 处权限；确认后生效）"
              : "Draft (widens 1; confirm to apply)",
          );

          // 5. Missing rules.check widening fields -> fail closed
          checkMode = "missing_fields";
          await ctrl.checkCurrentRules();
          assert.equal(
            collectText(dom.el("rules-verdict")),
            lang === "zh" ? "无法检查权限放宽" : "Widening check unavailable",
          );
          assert.match(dom.el("rules-verdict").title, /#439\/#441/);

          // 6. file_changed -> localized warning
          checkMode = "file_changed";
          await ctrl.checkCurrentRules();
          assert.match(
            dom.el("rules-verdict").title,
            lang === "zh"
              ? /磁盘上的文件已变动（file_changed），未写入/
              : /File changed on disk \(file_changed\)/,
          );

          // 7. Accounts empty + Doctor severity groups
          ctrl.renderAccountsRack();
          assert.match(
            collectText(dom.el("accounts")),
            lang === "zh" ? /还没有账号/ : /No accounts/,
          );
          await ctrl.loadDoctor();
          const docText = collectText(dom.el("doctor"));
          if (lang === "zh") {
            assert.match(docText, /错误（1）/);
            assert.match(docText, /警告（1）/);
            assert.match(docText, /说明（1）/);
          } else {
            assert.match(docText, /error \(1\)/);
            assert.match(docText, /warning \(1\)/);
            assert.match(docText, /info \(1\)/);
          }
        } finally {
          dom.restore();
        }
      });
    }
  });

  it("work-hours.js: localizes header, validation, popover, Ops editor, and all 4 #1297 combinations", async () => {
    const nowMs = Date.parse("2027-01-04T10:00:00Z"); // Monday
    for (const lang of ["en", "zh"] as const) {
      await withLangAsync(lang, async () => {
        // 1. Header state & span formatting
        const closedSummary = {
          closed: true,
          until: "2027-01-04T14:30:00Z",
          why: "spans" as const,
          rev: 1,
        };
        const closedView = normalizeHoursView({
          closed: true,
          until: "2027-01-04T14:30:00Z",
          why: "spans",
          own_seats: false,
          sources: false,
          tell_others: false,
          spans: [{ days: ["mon"], from: "22:00", to: "08:00" }],
          seats: [],
          waiting: 2,
          waiting_long: [],
          ignored: [],
        });
        assert.ok(closedView);
        const closedHeader = formatHoursHeaderState(closedSummary, closedView, nowMs, 1);
        assert.match(closedHeader.label, lang === "zh" ? /不接活 · 到 / : /Closed · until /);
        assert.match(closedHeader.title, lang === "zh" ? /有 2 条在等/ : /2 waiting/);

        const spanShort = formatSpanShort({
          days: ["mon", "tue", "wed", "thu", "fri"],
          from: "22:00",
          to: "08:00",
        });
        assert.equal(spanShort, lang === "zh" ? "工作日 22:00–08:00" : "Weekdays 22:00–08:00");

        const valErr = validateHoursSpans([{ days: [], from: "22:00", to: "08:00" }]);
        assert.match(
          valErr ?? "",
          lang === "zh" ? /时段 1：请至少选择一天/ : /Span 1: select at least one day/,
        );

        // 2. All 4 `(others_only, sources)` combinations (#1297) + foreign privacy banner
        const combos: [boolean, boolean, RegExp, RegExp][] = [
          [
            true,
            false,
            /Other users' messages wait\. What you write yourself goes through as usual\./,
            /别人的席位发来的先等着；你自己写的照送/,
          ],
          [
            true,
            true,
            /Messages from other users, scheduled tasks, and connected services wait\. Your own seats and what you write yourself go through as usual\./,
            /别人的席位发来的、你的定时任务和你接的外部服务发来的都先等着；你自己的席位之间、你自己写的照送/,
          ],
          [
            false,
            false,
            /Other users' and your own seats' messages wait\. Scheduled tasks, connected services, and what you write yourself go through as usual\./,
            /别人的席位和你自己的席位之间都先等着；你的定时任务、你接的外部服务发来的，以及你自己写的照送/,
          ],
          [
            false,
            true,
            /Messages from other users, your own seats, scheduled tasks, and connected services wait\. What you write yourself goes through as usual\./,
            /别人的席位、你自己的席位之间、你的定时任务和你接的外部服务发来的都先等着；你自己写的照送/,
          ],
        ];
        for (const [othersOnly, sources, enRe, zhRe] of combos) {
          const banner = formatSeatClosedBanner(
            { until: null, others_only: othersOnly },
            false,
            nowMs,
            false,
            sources,
          );
          assert.match(banner.detail, lang === "zh" ? zhRe : enRe);
        }

        const foreignBanner = formatSeatClosedBanner(
          { until: null, others_only: true },
          true,
          nowMs,
        );
        assert.match(
          foreignBanner.headline,
          lang === "zh"
            ? /现在不接活（未公开恢复时间）/
            : /Not taking work \(resume time not shared\)/,
        );
        assert.equal(
          formatSeatClosedTooltip({ until: null, others_only: true }, false, nowMs, false),
          lang === "zh" ? "不接活 · 直到改回来" : "Closed · until changed back",
        );

        // 3. Popover & Ops editor DOM check (data-hours-dur stays protocol-stable while visible label localizes)
        const dom = installFakeDom(["hours-btn", "hours-popover", "ops-hours-panel"]);
        try {
          const rawView = {
            closed: false,
            until: null,
            why: null,
            own_seats: false,
            sources: false,
            tell_others: false,
            spans: [{ days: ["mon"], from: "22:00", to: "08:00" }],
            seats: [],
            waiting: 0,
            waiting_long: [],
            ignored: [],
          };
          assert.ok(normalizeHoursView(rawView));
          const ctrl = createHoursController({
            page: { view: "dev", hoursPopoverOpen: false, line: "team" },
            ask: async () => ({ ok: true, result: rawView }),
            showReceipt: () => {},
            closeOtherTopPopovers: () => {},
            openOpsHours: () => {},
            now: () => nowMs,
          });
          await ctrl.refresh();
          ctrl.togglePopover();
          const pop = dom.el("hours-popover");
          const untilBtn = findAll(
            pop,
            (n) => n.tag === "button" && n.getAttribute("data-hours-dur") === "Until 08:00",
          )[0];
          assert.ok(untilBtn, `${lang}: data-hours-dur="Until 08:00" preserved`);
          assert.equal(untilBtn.textContent, lang === "zh" ? "到 08:00" : "Until 08:00");

          const opsText = collectText(dom.el("ops-hours-panel"));
          if (lang === "zh") {
            assert.match(opsText, /整台电脑的不接活时段/);
            assert.match(opsText, /定时任务和外部服务发来的也先等着/);
            assert.match(opsText, /在这里单独设置之前，跟随「我自己的席位之间也停」的设置。/);
          } else {
            assert.match(opsText, /Computer schedule \(closed hours\)/);
            assert.match(opsText, /Hold scheduled tasks & connected services/);
          }
        } finally {
          dom.restore();
        }
      });
    }
  });

  it("stats-view.js: localizes Ops Stats dashboard, spent breakdown, privacy 'others', and Drawer 24h strip", async () => {
    const rawStats = {
      line: "team",
      from: "2027-01-01T10:00:00Z",
      to: "2027-01-02T10:00:00Z",
      gather_ms: 5000,
      kept_from: "2027-01-01T12:00:00Z",
      answered_partial: true,
      seats: [
        {
          seat: "lead",
          received: 14,
          sent: 12,
          free: { n: 12, half: 6000, most: 11000 },
          turn: { n: 2, half: 45000, most: 90000 },
          answered: { n: 10, half: 120000, most: 300000 },
          otherwise: { not_open: 1 },
          spent: {
            turn_ms: 3_600_000,
            blocked_ms: 600_000,
            idle_ms: 1_800_000,
            closed_ms: 0,
            off_ms: 0,
            unknown_ms: 0,
          },
        },
      ],
      pairs: [
        { from: { kind: "others" }, to: { kind: "seat", name: "lead" }, n: 4 },
        { from: { kind: "person" }, to: { kind: "seat", name: "lead" }, n: 3 },
      ],
      not_delivered: { rejected: 1, expired: 2 },
    };
    const stats = normalizeLogStats(rawStats);
    assert.ok(stats);

    for (const lang of ["en", "zh"] as const) {
      await withLangAsync(lang, async () => {
        const dom = installFakeDom(["stats-body", "stats-scope", "drawer-stats"]);
        try {
          renderOpsStatsView(
            dom.doc as never,
            {
              bodyEl: dom.el("stats-body") as never,
              scopeEl: dom.el("stats-scope") as never,
            },
            {
              windowId: "24h",
              line: "team",
              loading: false,
              unsupported: false,
              errorText: null,
              stats,
            },
          );

          const scopeText = dom.el("stats-scope").textContent;
          const bodyText = collectText(dom.el("stats-body"));
          if (lang === "zh") {
            assert.match(scopeText, /line team，最近 24 小时，这台电脑上的席位/);
            assert.match(bodyText, /空着时送到/);
            assert.match(bodyText, /等一轮结束/);
            assert.match(bodyText, /多久答复/);
            assert.match(bodyText, /席位时间分布/);
            assert.match(bodyText, /别人的席位/);
            assert.match(bodyText, /没送到：3 条/);
            assert.match(bodyText, /九成在/);
          } else {
            assert.match(scopeText, /line team, the last 24 hours, seats on this computer/);
            assert.match(bodyText, /While free/);
            assert.match(bodyText, /Waited for a turn/);
            assert.match(bodyText, /Answered in/);
            assert.match(bodyText, /Seat time breakdown/);
            assert.match(bodyText, /other people's seats/);
            assert.match(bodyText, /not delivered: 3/);
          }

          // Unsupported daemon fallback localized cleanly
          renderOpsStatsView(
            dom.doc as never,
            {
              bodyEl: dom.el("stats-body") as never,
              scopeEl: dom.el("stats-scope") as never,
            },
            {
              windowId: "24h",
              line: "team",
              loading: false,
              unsupported: true,
              errorText: null,
              stats: null,
            },
          );
          assert.match(
            collectText(dom.el("stats-body")),
            lang === "zh"
              ? /请重启 batolin（batolin start），然后就能在这个页面查看消息投递统计/
              : /Restart batolin \(batolin start\) to view message delivery statistics on this page/,
          );

          // Drawer 24h summary & live block
          const summary = formatDrawerSeatStatsSummary(stats, "lead");
          assert.ok(summary);
          assert.match(summary.freeText, lang === "zh" ? /九成在/ : /9 in 10/);
          assert.match(summary.answeredText, lang === "zh" ? /（部分）/ : /\(partial\)/);

          const drawerBlock = createDrawerStatsBlock({
            doc: dom.doc as never,
            box: dom.el("drawer-stats") as never,
            ask: async () => ({ ok: true, result: rawStats }),
            open: () => ({
              line: "team",
              seat: "lead",
              seatObj: { seat: "lead", instance: "1", device_name: "mac-local" },
              localDevice: "mac-local",
              me: "lan:alice",
              connected: true,
            }),
            onOpenOpsStats: () => {},
          });
          await drawerBlock.refresh();
          const stripText = collectText(dom.el("drawer-stats"));
          assert.match(stripText, lang === "zh" ? /去运维看统计/ : /Stats in Ops/);
          assert.match(stripText, lang === "zh" ? /空着时送到 / : /while free /);
        } finally {
          dom.restore();
        }
      });
    }
  });

  it("overlay.js: joinBlocker and live overlay render switch cleanly between EN and ZH", () => {
    const sampleJoin = {
      index: 3,
      device_name: "desk-mac",
      address: "192.168.1.42",
      rejoin: true,
      created: "2027-01-02T10:00:00Z",
    };

    const enJoin = withLang("en", () => joinBlocker(sampleJoin, "P1"));
    assert.equal(enJoin.line, "LAN Hub");
    assert.equal(enJoin.detail, "Rejoin · request #3");

    const zhJoin = withLang("zh", () => joinBlocker(sampleJoin, "P1"));
    assert.equal(zhJoin.line, "局域网中枢");
    assert.equal(zhJoin.detail, "重新加入 · 申请 #3");

    const dom = installFakeDom(["overlay-shell", "proposal-sheet", "proposal-backdrop"]);
    try {
      const page = {
        line: "team",
        current: "team",
        lineOrder: ["team"],
        connected: true,
        quietMode: false,
        localDevice: "mac-local",
        me: "lan:alice",
        localRawStatus: { adapters: [], accounts: [], remote_accounts: [] },
        snoozedUntil: new Map(),
        priorityOverrides: new Map(),
        archivedAlerts: new Set(),
        decisionHistory: [],
        primarySeats: new Map(),
        status: { objects: new Map() },
        allLines: new Map(),
        activeDecision: null,
        activeSpawn: null,
        activeProposal: null,
        activeJoin: null,
        pendingUndo: null,
        artifactLightbox: null,
        decisionCtxExpanded: false,
      };
      const ctrl = createOverlayController({
        page,
        el: (id: string) => dom.el(id) as never,
        isImeComposing: () => false,
        isEditableTarget: () => false,
        fmtSize: (b: number) => `${b} B`,
        extractClipboardFiles: () => [],
        normalizeAttachmentName: (f: File) => f.name,
        ask: async () => ({ ok: true, result: {} }),
        hubOfRules: () => null,
        collectAllLineSnapshots: () => [
          { line: "team", objects: new Map(), threads: new Map(), rules: null },
        ],
        visibleDecisionInbox: () => ({ proposals: [], joins: [] }),
        openProposalSheet: () => {},
        openJoinSheet: () => {},
        openDecisionSheet: () => {},
        closeProposalSheet: () => {},
        renderProposalSheet: () => {},
        syncOverlaySheetBodyClass: () => {},
        enterSeatAction: async () => {},
        lifecycleSeatAction: async () => {},
        copyText: () => {},
        setQuietMode: () => {},
        snoozeBlocker: () => {},
        unsnoozeAllBlockers: () => {},
        stepDecisionQueue: () => {},
      });

      // Render in English first, then switch to Chinese without force=true to verify cache invalidation.
      withLang("en", () => {
        ctrl.render(false);
        assert.equal(dom.el("ov-search").placeholder, "Filter seats, lines, or items…");
        assert.match(collectText(dom.el("ov-list")), /All clear — no blocked seats/);
      });
      withLang("zh", () => {
        ctrl.render(false);
        assert.equal(dom.el("ov-search").placeholder, "筛选席位、line 或待办项…");
        assert.match(collectText(dom.el("ov-list")), /都顺着，没有卡住的席位/);
        assert.equal(dom.el("ov-tab-needs").title, "待决");
        assert.equal(dom.el("ov-tab-active").title, "活跃");
        assert.equal(dom.el("ov-tab-all").title, "全线");
      });
    } finally {
      dom.restore();
    }
  });
});
