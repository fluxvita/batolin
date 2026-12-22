// batolin ui's page scripts (4.13), run in Node with stand-ins for the browser's objects: data
// made visible as plain text, the token wiped from the address at once, no session with a
// Service Worker registered, the credential kept in this tab's sessionStorage only; and a scan
// that keeps the scripts off every way of putting a string into the page as HTML or code.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  call,
  STORAGE_KEY,
  serviceWorkersPresent,
  startSession,
  tokenFromHash,
} from "../src/ui/page/boot.js";
import { formatDurationShort, renderMarkdown, visible } from "../src/ui/page/text.js";

const PAGE = new URL("../src/ui/page/", import.meta.url);
const TOKEN = "BBBBBBBBBBBBBBBBBBBBBB";

describe("visible", () => {
  // Fails if a control character, DEL, a C1 character, a line separator or a character that
  // changes the writing direction comes through as itself.
  it("control and direction characters as marks", () => {
    assert.equal(visible("a\u001b[31mb"), "a␛[31mb");
    assert.equal(visible("x\u0000y\u007f"), "x␀y␡");
    assert.equal(visible("\u0085"), "⟨U+0085⟩");
    assert.equal(visible("evil‮txt.exe"), "evil⟨U+202E⟩txt.exe");
    for (const c of [
      0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x2066, 0x2067, 0x2068, 0x2069,
      0x2028, 0x2029,
    ]) {
      const out = visible(String.fromCodePoint(c));
      assert.notEqual(out, String.fromCodePoint(c), c.toString(16));
      assert.ok(out.includes(c.toString(16).toUpperCase().padStart(4, "0")));
    }
  });

  // Fails if a newline or tab is kept in a single-line field, or dropped from a message body;
  // or if ordinary text (other scripts, emoji, markup) is changed.
  it("newlines only with multiline; other text as it is", () => {
    assert.equal(visible("a\nb\tc"), "a␊b␉c");
    assert.equal(visible("a\nb\tc", { multiline: true }), "a\nb\tc");
    const plain = '<b>席位 dev</b> & "q" 🙂 عربى';
    assert.equal(visible(plain), plain);
    assert.equal(visible(42), "42");
  });
});

/** Stand-ins for the browser's objects; `fetchReply` answers POST session. */
function browser(o: {
  hash: string;
  kept?: string;
  registrations?: unknown[] | "throws" | "none";
  fetchReply?: { status: number; body: unknown };
}) {
  const replaced: string[] = [];
  const store = new Map<string, string>(o.kept === undefined ? [] : [[STORAGE_KEY, o.kept]]);
  const fetched: { url: string; init: Record<string, unknown> }[] = [];
  const location = { hash: o.hash, pathname: "/prefix/" };
  const env = {
    location,
    history: {
      replaceState: (_d: unknown, _u: string, url: string) => {
        replaced.push(url);
        location.hash = "";
      },
    },
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    navigator:
      o.registrations === "none"
        ? {}
        : {
            serviceWorker: {
              getRegistrations: async () => {
                if (o.registrations === "throws") throw new Error("no");
                return (o.registrations as unknown[] | undefined) ?? [];
              },
            },
          },
    fetch: async (url: string, init: Record<string, unknown>) => {
      // The address is already wiped when the exchange is made.
      assert.equal(location.hash, "", "the token is out of the address first");
      fetched.push({ url, init });
      const r = o.fetchReply ?? { status: 200, body: { ok: true, credential: "CRED" } };
      return { status: r.status, json: async () => r.body };
    },
  };
  return { env, replaced, store, fetched };
}

describe("opening a session", () => {
  // Fails if the token is not taken from the fragment, or something else is.
  it("the token from #token=", () => {
    assert.equal(tokenFromHash(`#token=${TOKEN}`), TOKEN);
    for (const h of ["", "#", "#token=", `#token=${TOKEN}&x=1`, `#x=${TOKEN}`, "#token=short"]) {
      assert.equal(tokenFromHash(h), null, h);
    }
  });

  // Fails if the address keeps the token, the exchange is not a POST of the token without
  // cookies, or the credential is not kept in sessionStorage.
  it("the token wiped, exchanged, the credential kept in this tab", async () => {
    const b = browser({ hash: `#token=${TOKEN}` });
    assert.deepEqual(await startSession(b.env), { credential: "CRED" });
    assert.deepEqual(b.replaced, ["/prefix/"]);
    assert.equal(b.fetched.length, 1);
    assert.equal(b.fetched[0]?.url, "session");
    assert.equal(b.fetched[0]?.init["method"], "POST");
    assert.equal(b.fetched[0]?.init["credentials"], "omit");
    assert.deepEqual(JSON.parse(String(b.fetched[0]?.init["body"])), { token: TOKEN });
    assert.equal(b.store.get(STORAGE_KEY), "CRED");
  });

  // Fails if a Service Worker on this origin does not stop the exchange (the token would go to
  // it), or the token stays in the address meanwhile.
  it("a Service Worker registered: no exchange", async () => {
    const b = browser({ hash: `#token=${TOKEN}`, registrations: [{}] });
    assert.deepEqual(await startSession(b.env), { problem: "service_worker" });
    assert.equal(b.fetched.length, 0);
    assert.deepEqual(b.replaced, ["/prefix/"]);
    assert.equal(
      await serviceWorkersPresent({ serviceWorker: { getRegistrations: async () => [1] } }),
      true,
    );
    assert.equal(await serviceWorkersPresent({}), false);
    assert.equal(await serviceWorkersPresent(undefined), false);
  });

  // Fails if a reload (no token, a kept credential) opens nothing, or a tab without either
  // makes a request.
  it("a reload uses the kept credential; nothing kept: no session", async () => {
    const reload = browser({ hash: "", kept: "KEPT" });
    assert.deepEqual(await startSession(reload.env), { credential: "KEPT" });
    assert.equal(reload.fetched.length, 0);
    const none = browser({ hash: "" });
    assert.deepEqual(await startSession(none.env), { problem: "no_token" });
    assert.equal(none.fetched.length, 0);
  });

  // Fails if a refused exchange keeps an old credential around, or counts as a session.
  it("refused: no credential kept", async () => {
    const b = browser({
      hash: `#token=${TOKEN}`,
      kept: "OLD",
      fetchReply: { status: 403, body: { ok: false, error: { code: "token_used" } } },
    });
    assert.deepEqual(await startSession(b.env), { problem: "refused" });
    assert.equal(b.store.has(STORAGE_KEY), false);
  });

  // Fails if a request does not carry the credential as a Bearer, or a 403 is not told apart.
  it("requests: Authorization Bearer, a 403 told apart", async () => {
    const seen: Record<string, unknown>[] = [];
    const fetch = async (_u: string, init: Record<string, unknown>) => {
      seen.push(init);
      return { status: 403, json: async () => ({ ok: false, error: { code: "session" } }) };
    };
    const r = await call(fetch, "CRED", "line.list", {}, "ops");
    assert.deepEqual(r, { ok: false, status: 403, error: { code: "session" } });
    assert.deepEqual(
      ((seen[0]?.["headers"] ?? {}) as Record<string, string>)["Authorization"],
      "Bearer CRED",
    );
    assert.deepEqual(JSON.parse(String(seen[0]?.["body"])), {
      op: "line.list",
      params: {},
      line: "ops",
    });
  });
});

describe("the page's scripts", () => {
  // Fails if a page script uses any way of turning a string into HTML or code: innerHTML,
  // outerHTML, insertAdjacentHTML, document.write, eval, new Function, string timers,
  // DOMParser, createContextualFragment, srcdoc, or a localStorage/cookie credential.
  it("no string becomes HTML or code", () => {
    const forbidden = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\binsertAdjacentHTML\b/,
      /\bdocument\.write/,
      /\beval\s*\(/,
      /\bFunction\s*\(/,
      /\bset(Timeout|Interval)\s*\(\s*["'`]/,
      /\bDOMParser\b/,
      /\bcreateContextualFragment\b/,
      /\bsrcdoc\b/,
      /\blocalStorage\b/,
      /\bdocument\.cookie\b/,
      /\bserviceWorker\.register\b/,
    ];
    const files = readdirSync(PAGE).filter((f) => f.endsWith(".js"));
    assert.deepEqual(files.sort(), [
      "app.js",
      "avatars.js",
      "boot.js",
      "collab.js",
      "dom.js",
      "graph.js",
      "icons.js",
      "model.js",
      "motion.js",
      "notify.js",
      "overlay.js",
      "overview.js",
      "text.js",
      "threads.js",
    ]);
    for (const f of files) {
      const text = readFileSync(new URL(f, PAGE), "utf8");
      for (const re of forbidden) assert.ok(!re.test(text), `${f}: ${re}`);
    }
  });
});

describe("renderMarkdown (pure DOM, CSP safe)", () => {
  type FakeNode = {
    tag: string;
    className: string;
    textContent: string;
    href?: string;
    target?: string;
    rel?: string;
    type?: string;
    title?: string;
    children: FakeNode[];
    listeners: Record<string, ((ev: { stopPropagation: () => void }) => void)[]>;
    classList: {
      set: Set<string>;
      add: (...c: string[]) => void;
      remove: (...c: string[]) => void;
      contains: (c: string) => boolean;
      toggle: (c: string, force?: boolean) => void;
    };
    appendChild: (n: FakeNode) => FakeNode;
    append: (...ns: FakeNode[]) => void;
    addEventListener: (ev: string, fn: (e: { stopPropagation: () => void }) => void) => void;
  };

  function fakeDoc() {
    const makeEl = (tag: string): FakeNode => {
      const set = new Set<string>();
      const node: FakeNode = {
        tag,
        className: "",
        textContent: "",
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
        appendChild: (n) => {
          node.children.push(n);
          return n;
        },
        append: (...ns) => {
          node.children.push(...ns);
        },
        addEventListener: (ev, fn) => {
          const list = node.listeners[ev] ?? [];
          list.push(fn);
          node.listeners[ev] = list;
        },
      };
      return node;
    };
    return {
      createElement: (tag: string) => makeEl(tag),
      createTextNode: (txt: string) => ({ ...makeEl("#text"), textContent: txt }),
    };
  }

  function findAll(root: FakeNode, pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const ch of n.children) walk(ch);
    };
    walk(root);
    return out;
  }

  it("renders headings, lists, code blocks, tables, safe links, file chips, and neutralizes javascript: & bidi", () => {
    const doc = fakeDoc();
    const copied: string[] = [];
    const md = [
      "## 结案报告",
      "",
      "已完成 **核心修改**，详见 [app.js](file:///tmp/demo/app.js) 与 [官网](https://example.com/ok) 以及 [坏链](javascript:alert(1))。",
      "",
      "| 项目 | 状态 |",
      "| --- | --- |",
      "| 测试 | `55/55 PASS` |",
      "",
      "- 项目一 ‮spoof",
      "- 项目二",
      "",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    const el = renderMarkdown(doc as unknown as Parameters<typeof renderMarkdown>[0], md, {
      onCopy: (txt) => copied.push(txt),
    }) as unknown as FakeNode;

    assert.equal(findAll(el, (n) => n.tag === "h4").length, 1);
    assert.equal(findAll(el, (n) => n.tag === "table").length, 1);
    assert.equal(findAll(el, (n) => n.tag === "ul").length, 1);
    assert.equal(findAll(el, (n) => n.tag === "strong").length, 1);

    // Only https:// link becomes <a>; javascript: is never an <a>!
    const anchors = findAll(el, (n) => n.tag === "a");
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0]?.href, "https://example.com/ok");
    assert.equal(anchors[0]?.rel, "noopener noreferrer");

    // file:// link becomes a clickable chip that copies local path
    const chips = findAll(el, (n) => n.className === "md-file-chip");
    assert.equal(chips.length, 1);
    chips[0]?.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(copied[0], "/tmp/demo/app.js");

    // Code block has a copy button copying the exact code
    const copyBtns = findAll(el, (n) => n.className === "md-code-copy");
    assert.equal(copyBtns.length, 1);
    copyBtns[0]?.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(copied[1], "const ok = true;");

    // Bidi control char is escaped via visible()
    const texts = findAll(el, (n) => n.tag === "#text").map((n) => n.textContent);
    assert.ok(texts.some((s) => s.includes("⟨U+202E⟩")));
  });

  it("formats short durations and clamps collapsible long replies", () => {
    assert.equal(formatDurationShort(15_000), "15s");
    assert.equal(formatDurationShort(134_000), "2m14s");
    assert.equal(formatDurationShort(3_660_000), "1h01m");

    const doc = fakeDoc();
    const longMd = Array.from({ length: 26 }, (_, i) => `- 第 ${i + 1} 行验收结论`).join("\n");
    const root = renderMarkdown(doc as unknown as Parameters<typeof renderMarkdown>[0], longMd, {
      collapsible: true,
      collapseLines: 10,
    }) as unknown as FakeNode;
    const content = root.children[0];
    const toggle = root.children[1];
    assert.ok(content !== undefined && toggle !== undefined);
    assert.equal(content.classList.contains("is-clamped"), true);
    assert.equal(toggle.textContent, "展开全文");
    toggle.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(content.classList.contains("is-clamped"), false);
    assert.equal(toggle.textContent, "收起");

    // Controlled expanded state persists across poll-triggered re-renders and reports toggles
    const events: boolean[] = [];
    const expandedRoot = renderMarkdown(
      doc as unknown as Parameters<typeof renderMarkdown>[0],
      longMd,
      {
        collapsible: true,
        collapseLines: 10,
        expanded: true,
        onToggleExpand: (next) => events.push(next),
      },
    ) as unknown as FakeNode;
    const expContent = expandedRoot.children[0];
    const expToggle = expandedRoot.children[1];
    assert.ok(expContent !== undefined && expToggle !== undefined);
    assert.equal(expContent.classList.contains("is-clamped"), false);
    assert.equal(expToggle.textContent, "收起");
    expToggle.listeners["click"]?.[0]?.({ stopPropagation: () => {} });
    assert.equal(expContent.classList.contains("is-clamped"), true);
    assert.equal(expToggle.textContent, "展开全文");
    assert.deepEqual(events, [false]);
  });
});
