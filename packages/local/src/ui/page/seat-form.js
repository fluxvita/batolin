// Declaring a seat and removing a declaration from the page (spec §4.13/§4.14, decision 0051).
// Pure DOM nodes only; 100% CSP safe.
// External names (device, session, account, seat) use `quoted` from `text.js` (matching
// `packages/local/src/names.ts` and #698 without the regex `v` flag) on their own indented lines.

import { iconEl } from "./icons.js";
import { hideOverlaySurface, showOverlaySurface } from "./motion.js";
import { quoted, textElement, visible } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * Splits a directory path into a short display basename and cleaned full path for dropdown rows.
 * @param {string} rawPath
 * @returns {{ name: string, path: string }}
 */
export function splitDirectoryLabel(rawPath) {
  const clean = visible(rawPath);
  const trimmed = clean.replace(/[\\/]+$/, "");
  if (trimmed === "") return { name: clean || "/", path: clean };
  const parts = trimmed.split(/[\\/]/).filter((p) => p !== "");
  const name = parts[parts.length - 1] ?? trimmed;
  return { name, path: clean };
}

/**
 * Quotes a single POSIX shell argument cleanly for copyable terminal commands.
 * @param {string} word
 * @returns {string}
 */
export function quoteShellWord(word) {
  if (/^[A-Za-z0-9._/:=-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** @param {string} tag @param {string} cls */
function h(tag, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  return node;
}

/**
 * @typedef {{
 *   line: string,
 *   name: string,
 *   host: string,
 *   cwd: string,
 *   run: "on_message" | "manual",
 *   account: string,
 *   permission_mode: string,
 *   provider: string,
 *   model: string,
 *   profile: string,
 *   prompt: string,
 * }} SeatFormDraft
 */

/**
 * @typedef {{
 *   config_dir: string | null,
 *   label: string | null,
 *   allows_batolin: boolean | null,
 *   profiles: string[] | null,
 * }} AccountChoice
 */

/**
 * @typedef {{
 *   host: string,
 *   accounts: AccountChoice[],
 *   permission_modes: string[],
 *   mode_required: boolean,
 *   mode_default: string | null,
 *   options: Record<string, string[]>,
 * }} HostChoice
 */

/**
 * @typedef {{
 *   hosts: HostChoice[],
 *   directories: string[],
 * }} SeatChoices
 */

/**
 * @typedef {{
 *   running: string | null,
 *   queued: number,
 *   stays: boolean,
 *   session: { name: string | null, comes_back: boolean } | null,
 *   drops_at: number | null,
 * }} SeatNowLike
 */

/**
 * @param {HostChoice | null | undefined} hc
 * @param {string} draftHost
 * @returns {boolean}
 */
function hostSupportsProfile(hc, draftHost) {
  if (hc !== null && hc !== undefined) {
    return hc.accounts.some((a) => a.profiles !== null && a.profiles !== undefined);
  }
  return draftHost.trim() === "dsh";
}

/**
 * @param {HostChoice | null | undefined} hc
 * @param {"provider" | "model"} key
 * @param {string} draftHost
 * @returns {boolean}
 */
function hostSupportsOption(hc, key, draftHost) {
  if (hc !== null && hc !== undefined) {
    return Object.hasOwn(hc.options ?? {}, key);
  }
  const h = draftHost.trim();
  if (h === "dsh") return key === "provider" || key === "model";
  if (h === "codex") return key === "model";
  return false;
}

/**
 * Builds `seat.add` params strictly from the user's draft (never sending `limited: false`).
 * @param {SeatFormDraft} draft
 * @param {HostChoice | null} hostChoice
 * @returns {Record<string, unknown>}
 */
export function buildSeatAddParams(draft, hostChoice = null) {
  /** @type {Record<string, unknown>} */
  const params = {
    line: draft.line.trim() || "default",
    name: draft.name.trim(),
    host: draft.host.trim(),
    cwd: draft.cwd.trim(),
    run: draft.run === "manual" ? "manual" : "on_message",
  };
  if (draft.account.trim() !== "") params["account"] = draft.account.trim();
  const mode = draft.permission_mode.trim();
  if (mode !== "") params["permission_mode"] = mode;
  else if (hostChoice?.mode_required && hostChoice.mode_default) {
    params["permission_mode"] = hostChoice.mode_default;
  }
  if (draft.prompt.trim() !== "") params["prompt"] = draft.prompt;
  /** @type {Record<string, string>} */
  const options = {};
  if (hostSupportsOption(hostChoice, "provider", draft.host) && draft.provider.trim() !== "") {
    options["provider"] = draft.provider.trim();
  }
  if (hostSupportsOption(hostChoice, "model", draft.host) && draft.model.trim() !== "") {
    options["model"] = draft.model.trim();
  }
  if (Object.keys(options).length > 0) params["options"] = options;
  if (hostSupportsProfile(hostChoice, draft.host)) {
    const profile = draft.profile.trim();
    if (profile !== "") params["argv"] = [draft.host.trim() || "dsh", "--profile", profile];
  }
  return params;
}

/**
 * Builds the copyable `batolin seat add ...` terminal command containing ONLY the options the
 * user opted into. Uses uppercase placeholders with no angle brackets (safe to paste into a shell)
 * and includes the typed initial prompt when present (`--prompt -` for multiline).
 * @param {SeatFormDraft} draft
 * @param {{ runAlways?: boolean, skipPrompts?: boolean, customArgv?: boolean, replace?: boolean, hostChoice?: HostChoice | null }} [opts]
 * @returns {{ command: string, promptNote: string | null, placeholderNote: string | null }}
 */
export function buildTerminalAddCommand(draft, opts = {}) {
  const line = draft.line.trim() || "default";
  const hc = opts.hostChoice ?? null;
  /** @type {string[]} */
  const placeholders = [];
  const name = draft.name.trim() || "NAME";
  if (draft.name.trim() === "") placeholders.push("NAME");
  const target = line === "default" ? name : `${line}:${name}`;
  const parts = ["batolin seat add", quoteShellWord(target)];
  const host = draft.host.trim() || "HOST";
  if (draft.host.trim() === "") placeholders.push("HOST");
  parts.push("--host", quoteShellWord(host));
  if (draft.cwd.trim() !== "") parts.push("--cwd", quoteShellWord(draft.cwd.trim()));
  if (opts.runAlways) parts.push("--run always");
  else if (draft.run === "manual") parts.push("--run manual");
  if (draft.account.trim() !== "") parts.push("--account", quoteShellWord(draft.account.trim()));
  if (opts.skipPrompts) {
    parts.push("--permission-mode MODE");
    placeholders.push("MODE");
  } else if (draft.permission_mode.trim() !== "") {
    parts.push("--permission-mode", quoteShellWord(draft.permission_mode.trim()));
  }
  if (hostSupportsOption(hc, "provider", draft.host) && draft.provider.trim() !== "") {
    parts.push("--provider", quoteShellWord(draft.provider.trim()));
  }
  if (hostSupportsOption(hc, "model", draft.host) && draft.model.trim() !== "") {
    parts.push("--model", quoteShellWord(draft.model.trim()));
  }
  if (hostSupportsProfile(hc, draft.host) && draft.profile.trim() !== "") {
    parts.push("--profile", quoteShellWord(draft.profile.trim()));
  }
  if (opts.replace) parts.push("--replace");
  let promptNote = null;
  if (draft.prompt.trim() !== "") {
    if (draft.prompt.includes("\n") || draft.prompt.includes("\r")) {
      parts.push("--prompt -");
      promptNote =
        "Your initial prompt has multiple lines; pipe or paste it into stdin for --prompt -.";
    } else {
      parts.push("--prompt", quoteShellWord(draft.prompt));
    }
  }
  if (opts.customArgv) {
    parts.push("-- COMMAND");
    placeholders.push("COMMAND");
  }
  const placeholderNote =
    placeholders.length === 0
      ? null
      : placeholders.length === 1
        ? `Replace ${placeholders[0]} before you run it.`
        : placeholders.length === 2
          ? `Replace ${placeholders[0]} and ${placeholders[1]} before you run it.`
          : `Replace ${placeholders.slice(0, -1).join(", ")}, and ${placeholders[placeholders.length - 1]} before you run it.`;
  return { command: parts.join(" "), promptNote, placeholderNote };
}

/**
 * Maps a `seat.add` backend error to the closest form field with concise guidance.
 * @param {{ code?: unknown, message?: unknown } | null | undefined} error
 * @returns {{ field: string, message: string }}
 */
export function mapSeatAddErrorField(error) {
  const code = typeof error?.code === "string" ? error.code : "error";
  const msg = typeof error?.message === "string" ? error.message.trim() : "";
  const raw = msg || code;
  if (/dsh profile/i.test(raw)) {
    return {
      field: "profile",
      message: `${raw} Run batolin start --dsh-seat-profile in a terminal to create it.`,
    };
  }
  if (/provider/i.test(raw)) return { field: "provider", message: raw };
  if (/model/i.test(raw)) return { field: "model", message: raw };
  if (/permission_mode|permission mode/i.test(raw))
    return { field: "permission_mode", message: raw };
  if (/\bcwd\b|directory|trust|sandbox/i.test(raw)) return { field: "cwd", message: raw };
  if (/account/i.test(raw)) return { field: "account", message: raw };
  if (/wildcard|declared already|name/i.test(raw)) return { field: "name", message: raw };
  if (/\bhost\b|adapter|dsh.*old/i.test(raw)) return { field: "host", message: raw };
  if (/\brun\b/i.test(raw)) return { field: "run", message: raw };
  return { field: "form", message: raw };
}

/**
 * Describes what happens when removing a declared seat (decision 0051, matching `seat-rm.ts`).
 * External names are isolated into `quotedName` so the UI renders them on their own line (#698).
 * @param {string} line
 * @param {string} name
 * @param {SeatNowLike} now
 * @returns {{ text: string, quotedName?: string }[]}
 */
export function describeSeatRemovalImpact(line, name, now) {
  /** @type {{ text: string, quotedName?: string }[]} */
  const items = [];
  if (now.drops_at !== null) {
    const dt = new Date(now.drops_at);
    const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
    const when = Number.isFinite(dt.getTime())
      ? ` (otherwise at ${pad(dt.getHours())}:${pad(dt.getMinutes())})`
      : "";
    items.push({
      text: `Already taken out of config.json by hand. Nothing is written to config.json; its name and undelivered messages are removed now${when}.`,
    });
  }
  if (now.stays) {
    items.push({
      text: "It stays a seat with its name and messages because it was also registered or joined by a session. batolin stops starting it; batolin seat unregister gives its name up.",
    });
    if (now.running !== null) {
      items.push({
        text: `What batolin started for it (${now.running}) ends its turn, then stops; messages wait for the next session.`,
      });
    }
    return items;
  }
  items.push({ text: "New messages to it are refused at once." });
  if (now.running === "blocked") {
    items.push({
      text: `It is waiting for an answer; until answered it does not stop. To stop it now, run: batolin seat stop ${name} --line ${line}`,
    });
  } else if (now.running !== null) {
    items.push({
      text: `What batolin started for it (${now.running}) ends its turn, then stops.`,
    });
  }
  if (now.session !== null) {
    if (now.session.name !== null) {
      items.push({
        text: "The session that holds this seat continues until it is idle:",
        quotedName: quoted(now.session.name),
      });
    } else {
      items.push({ text: "The session that holds this seat continues until it is idle." });
    }
    if (now.session.comes_back) {
      items.push({
        text: `A session named ${line}:${name} will come back as an undeclared seat; rename it or run batolin leave inside it.`,
      });
    }
  }
  if (now.queued > 0) {
    items.push({
      text:
        now.queued === 1
          ? "1 undelivered message is dropped, and its sender is told."
          : `${now.queued} undelivered messages are dropped, and their senders are told.`,
    });
  }
  return items;
}

/**
 * Renders a quoted external name on its own indented line per PR #698 confirmation convention.
 * @param {string} rawName
 * @param {string} [extraCls]
 */
function quotedNameLine(rawName, extraCls = "") {
  const p = t("p", quoted(rawName), {
    className: `confirm-quoted-name mono${extraCls ? ` ${extraCls}` : ""}`,
  });
  return p;
}

/**
 * Renders a JSON declaration as one element per line so `{` and `}` align strictly on the left
 * and any wrapped long line (such as `"prompt"`) indents deeper than its own key.
 * @param {unknown} declaration
 */
function renderDeclarationBlock(declaration) {
  const box = h("div", "confirm-json mono");
  const lines = JSON.stringify(declaration, null, 2).split("\n");
  for (const rawLine of lines) {
    const lead = Math.min(8, /^ */.exec(rawLine)?.[0].length ?? 0);
    const bucket = lead - (lead % 2);
    box.append(
      t("div", rawLine.slice(lead), {
        className: `seat-confirm-line seat-confirm-indent-${bucket}`,
      }),
    );
  }
  return box;
}

/** @returns {SeatFormDraft} */
function emptyDraft(line = "default") {
  return {
    line,
    name: "",
    host: "",
    cwd: "",
    run: "on_message",
    account: "",
    permission_mode: "",
    provider: "",
    model: "",
    profile: "",
    prompt: "",
  };
}

/**
 * @param {{
 *   page: any,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   onLinesChanged: () => Promise<void> | void,
 *   onSeatCreated?: (line: string, seat: string, run: "on_message" | "manual") => Promise<void> | void,
 *   onSeatRemoved: (line: string, seat: string, stays?: boolean) => void,
 * }} deps
 */
export function createSeatFormController(deps) {
  const { page } = deps;
  /** @type {HTMLElement | null} */
  let lastFocus = null;
  let open = false;
  let openSeq = 0;
  let busy = false;
  let writing = false;
  let hasSavedDraft = false;
  /** @type {SeatChoices | null} */
  let choices = null;
  /** @type {Record<string, string>} */
  let fieldErrors = {};
  /** @type {SeatFormDraft} */
  let draft = emptyDraft();
  let termOpts = {
    runAlways: false,
    skipPrompts: false,
    customArgv: false,
    replace: false,
  };

  function sheetEl() {
    return document.getElementById("seat-form-sheet");
  }
  function backdropEl() {
    return document.getElementById("seat-form-backdrop");
  }

  function isSeatFormOpen() {
    return open;
  }

  function isSeatFormWriting() {
    return writing;
  }

  /**
   * @typedef {{
   *   value: string,
   *   label: string,
   *   sub?: string | undefined,
   *   badge?: string | undefined,
   *   title?: string | undefined,
   * }} DropdownOption
   */

  /**
   * @type {{
   *   id: string,
   *   panel: HTMLElement,
   *   anchor: HTMLElement,
   *   trigger: HTMLElement,
   *   allItems: DropdownOption[],
   *   filtered: DropdownOption[],
   *   selectedValue: string,
   *   combobox: boolean,
   *   hiIndex: number,
   *   emptyMessage: string,
   *   filterInput: HTMLInputElement | null,
   *   onSelect: (value: string) => void,
   *   cleanup: () => void,
   * } | null}
   */
  let activeDropdown = null;

  /** @param {boolean} [restoreFocus] */
  function closeActiveDropdown(restoreFocus = false) {
    const dd = activeDropdown;
    if (dd === null) return;
    activeDropdown = null;
    dd.cleanup();
    dd.panel.classList?.remove("is-visible", "is-above");
    dd.panel.remove();
    dd.trigger.classList?.remove("is-open");
    dd.trigger.setAttribute("aria-expanded", "false");
    dd.anchor.classList?.remove("is-open");
    if (restoreFocus && typeof dd.trigger.focus === "function") {
      dd.trigger.focus();
    }
  }

  /** @param {HTMLElement} panel @param {HTMLElement} anchor */
  function positionDropdown(panel, anchor) {
    const r =
      typeof anchor.getBoundingClientRect === "function" ? anchor.getBoundingClientRect() : null;
    if (r === null || (r.width === 0 && r.height === 0)) return;
    const winW =
      typeof window !== "undefined" && typeof window.innerWidth === "number"
        ? window.innerWidth
        : 1280;
    const winH =
      typeof window !== "undefined" && typeof window.innerHeight === "number"
        ? window.innerHeight
        : 800;
    const pad = 10;
    const gap = 5;
    const width = Math.max(180, Math.min(Math.round(r.width), winW - pad * 2));
    panel.style.width = `${width}px`;
    const left = Math.max(pad, Math.min(Math.round(r.left), winW - width - pad));
    panel.style.left = `${left}px`;
    const pr =
      typeof panel.getBoundingClientRect === "function" ? panel.getBoundingClientRect() : null;
    const panelH =
      panel.offsetHeight > 0 ? panel.offsetHeight : pr !== null && pr.height > 0 ? pr.height : 220;
    const spaceBelow = winH - r.bottom - gap - pad;
    const spaceAbove = r.top - gap - pad;
    const above = spaceBelow < Math.min(panelH, 240) && spaceAbove > spaceBelow;
    panel.classList?.toggle("is-above", above);
    const top = above
      ? Math.max(pad, Math.round(r.top - gap - Math.min(panelH, spaceAbove)))
      : Math.min(winH - pad - 48, Math.round(r.bottom + gap));
    panel.style.top = `${top}px`;
  }

  /** Renders filtered option buttons inside the active dropdown panel. */
  function renderDropdownItems() {
    const dd = activeDropdown;
    if (dd === null) return;
    const q = dd.filterInput !== null ? dd.filterInput.value.trim().toLowerCase() : "";
    dd.filtered =
      q === ""
        ? dd.allItems
        : dd.allItems.filter(
            (it) =>
              it.label.toLowerCase().includes(q) ||
              it.value.toLowerCase().includes(q) ||
              (it.sub?.toLowerCase().includes(q) ?? false),
          );
    if (dd.filtered.length === 0) {
      dd.hiIndex = -1;
      dd.panel.replaceChildren(t("p", dd.emptyMessage, { className: "sf-dd-empty" }));
      positionDropdown(dd.panel, dd.anchor);
      return;
    }
    if (dd.combobox) {
      if (dd.hiIndex >= dd.filtered.length) dd.hiIndex = -1;
    } else if (dd.hiIndex < 0 || dd.hiIndex >= dd.filtered.length) {
      const selIdx = dd.filtered.findIndex((it) => it.value === dd.selectedValue);
      dd.hiIndex = Math.max(selIdx, 0);
    }
    /** @type {HTMLElement[]} */
    const rows = [];
    dd.filtered.forEach((it, idx) => {
      const isSelected = it.value === dd.selectedValue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "option";
      btn.className = `sf-dd-item${isSelected ? " is-selected" : ""}${idx === dd.hiIndex ? " is-hi" : ""}`;
      btn.dataset["value"] = it.value;
      btn.setAttribute("aria-selected", String(isSelected));
      if (it.title) btn.title = it.title;
      const main = h("span", "sf-dd-main");
      main.append(t("span", it.label, { className: "sf-dd-lbl" }));
      if (it.sub) main.append(t("span", it.sub, { className: "sf-dd-sub mono" }));
      btn.append(main);
      const right = h("span", "sf-dd-right");
      if (it.badge) right.append(t("span", it.badge, { className: "sf-dd-badge mono" }));
      if (isSelected) right.append(iconEl(document, "check", { size: 12, className: "sf-dd-chk" }));
      if (right.childNodes.length > 0) btn.append(right);
      btn.addEventListener("pointerenter", () => {
        if (activeDropdown !== dd || dd.hiIndex === idx) return;
        dd.hiIndex = idx;
        syncDropdownHighlight();
      });
      btn.addEventListener("mousedown", (e) => {
        // Keep focus on combobox text input while clicking a suggestion.
        if (dd.filterInput !== null) e.preventDefault();
      });
      btn.addEventListener("click", () => {
        const val = it.value;
        const selectCb = dd.onSelect;
        closeActiveDropdown(false);
        selectCb(val);
      });
      rows.push(btn);
    });
    dd.panel.replaceChildren(...rows);
    positionDropdown(dd.panel, dd.anchor);
  }

  function syncDropdownHighlight() {
    const dd = activeDropdown;
    if (dd === null) return;
    let i = 0;
    for (const ch of [...dd.panel.children]) {
      const isHi = i === dd.hiIndex;
      ch.classList?.toggle("is-hi", isHi);
      if (isHi && typeof (/** @type {HTMLElement} */ (ch).scrollIntoView) === "function") {
        /** @type {HTMLElement} */ (ch).scrollIntoView({ block: "nearest" });
      }
      i++;
    }
  }

  /**
   * Opens a Drafting-Line Porcelain dropdown menu anchored to `anchor`.
   * @param {{
   *   id: string,
   *   anchor: HTMLElement,
   *   trigger: HTMLElement,
   *   items: DropdownOption[],
   *   selectedValue: string,
   *   combobox?: boolean,
   *   filterInput?: HTMLInputElement | null,
   *   emptyMessage?: string,
   *   onSelect: (value: string) => void,
   * }} opts
   */
  function openDropdown(opts) {
    if (activeDropdown?.id === opts.id) {
      closeActiveDropdown(false);
      return;
    }
    closeActiveDropdown(false);
    const sheet = sheetEl();
    const mount = document.body ?? sheet;
    if (mount === null) return;
    const panel = document.createElement("div");
    panel.className = "sf-dropdown";
    panel.role = "listbox";
    panel.setAttribute("data-sf-dropdown", opts.id);
    mount.append(panel);

    /** @param {Event} e */
    const onDocPointerDown = (e) => {
      const target = /** @type {Node | null} */ (e.target ?? null);
      if (target === null) return;
      if (
        (typeof panel.contains === "function" && panel.contains(target)) ||
        (typeof opts.anchor.contains === "function" && opts.anchor.contains(target)) ||
        (typeof opts.trigger.contains === "function" && opts.trigger.contains(target))
      ) {
        return;
      }
      closeActiveDropdown(false);
    };
    /** @param {KeyboardEvent} e */
    const onDocKeyDown = (e) => {
      const dd = activeDropdown;
      if (dd === null) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        closeActiveDropdown(true);
        return;
      }
      if (e.key === "Tab") {
        closeActiveDropdown(false);
        return;
      }
      if (dd.filtered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        dd.hiIndex = dd.hiIndex < 0 ? 0 : (dd.hiIndex + 1) % dd.filtered.length;
        syncDropdownHighlight();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        dd.hiIndex =
          dd.hiIndex < 0
            ? dd.filtered.length - 1
            : (dd.hiIndex - 1 + dd.filtered.length) % dd.filtered.length;
        syncDropdownHighlight();
      } else if (e.key === "Enter") {
        if (dd.hiIndex >= 0 && dd.hiIndex < dd.filtered.length) {
          const picked = dd.filtered[dd.hiIndex];
          if (picked !== undefined) {
            e.preventDefault();
            e.stopPropagation?.();
            const selectCb = dd.onSelect;
            closeActiveDropdown(false);
            selectCb(picked.value);
          }
        } else if (dd.combobox) {
          closeActiveDropdown(false);
        }
      }
    };
    const onSheetScroll = () => {
      if (activeDropdown !== null) positionDropdown(activeDropdown.panel, activeDropdown.anchor);
    };
    const onWinResize = () => {
      if (activeDropdown !== null) positionDropdown(activeDropdown.panel, activeDropdown.anchor);
    };

    document.addEventListener?.("pointerdown", onDocPointerDown, true);
    document.addEventListener?.("keydown", onDocKeyDown, true);
    sheet?.addEventListener?.("scroll", onSheetScroll, { passive: true });
    if (typeof window !== "undefined") window.addEventListener?.("resize", onWinResize);

    activeDropdown = {
      id: opts.id,
      panel,
      anchor: opts.anchor,
      trigger: opts.trigger,
      allItems: opts.items,
      filtered: opts.items,
      selectedValue: opts.selectedValue,
      combobox: opts.combobox === true,
      hiIndex: -1,
      emptyMessage: opts.emptyMessage ?? "No matching option.",
      filterInput: opts.filterInput ?? null,
      onSelect: opts.onSelect,
      cleanup: () => {
        document.removeEventListener?.("pointerdown", onDocPointerDown, true);
        document.removeEventListener?.("keydown", onDocKeyDown, true);
        sheet?.removeEventListener?.("scroll", onSheetScroll);
        if (typeof window !== "undefined") window.removeEventListener?.("resize", onWinResize);
      },
    };
    opts.trigger.classList?.add("is-open");
    opts.trigger.setAttribute("aria-expanded", "true");
    opts.anchor.classList?.add("is-open");
    renderDropdownItems();
    void panel.offsetWidth;
    panel.classList?.add("is-visible");
  }

  /** @param {boolean} [restoreFocus] @param {{ clearDraft?: boolean, force?: boolean }} [opts] */
  function closeSeatFormSheet(restoreFocus = true, opts = {}) {
    if (writing && opts.force !== true) return;
    closeActiveDropdown(false);
    const sheet = sheetEl();
    const backdrop = backdropEl();
    const wasOpen = open;
    openSeq += 1;
    open = false;
    busy = false;
    if (opts.force === true) writing = false;
    if (opts.clearDraft === true) {
      hasSavedDraft = false;
      fieldErrors = {};
      draft = emptyDraft(page.line || "default");
      termOpts = { runAlways: false, skipPrompts: false, customArgv: false, replace: false };
    }
    if (sheet !== null) {
      hideOverlaySurface(sheet, backdrop, {
        onHidden: () => {
          if (!open) sheet.replaceChildren();
        },
      });
    } else if (backdrop !== null) {
      backdrop.hidden = true;
    }
    const prev = lastFocus;
    lastFocus = null;
    if (wasOpen && restoreFocus) deps.restoreFocusTarget(prev);
  }

  /** @param {string} title @param {string} eyebrow */
  function buildHeader(eyebrow, title) {
    const head = h("div", "prop-head");
    const info = h("div", "");
    info.append(
      t("p", eyebrow, { className: "eyebrow" }),
      t("h2", title, { className: "prop-title" }),
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = "Close (Esc)";
    closeBtn.setAttribute("aria-label", "Close dialog");
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", () => closeSeatFormSheet());
    head.append(info, closeBtn);
    return head;
  }

  /** @returns {HostChoice | null} */
  function selectedHostChoice() {
    if (choices === null) return null;
    return choices.hosts.find((x) => x.host === draft.host) ?? choices.hosts[0] ?? null;
  }

  /** @param {HostChoice | null} hc @returns {AccountChoice | null} */
  function selectedAccountChoice(hc) {
    if (hc === null || hc.accounts.length === 0) return null;
    return (
      hc.accounts.find((a) => (a.config_dir ?? "") === draft.account) ?? hc.accounts[0] ?? null
    );
  }

  /** @param {HostChoice} hc */
  function applyHostDefaults(hc) {
    draft.host = hc.host;
    const firstAcct = hc.accounts[0];
    draft.account = firstAcct?.config_dir ?? "";
    draft.permission_mode = hc.mode_default ?? "";
    draft.profile = hostSupportsProfile(hc, hc.host) ? (firstAcct?.profiles?.[0] ?? "batolin") : "";
    draft.provider = hostSupportsOption(hc, "provider", hc.host)
      ? (hc.options["provider"]?.[0] ?? "")
      : "";
    draft.model = hostSupportsOption(hc, "model", hc.host) ? (hc.options["model"]?.[0] ?? "") : "";
  }

  /** @type {Set<string>} */
  let renderedFields = new Set();

  /** @param {string} field @param {HTMLElement} control @param {string} labelText @param {HTMLElement} [extra] @param {string} [labelFor] */
  function makeField(field, labelText, control, extra, labelFor) {
    renderedFields.add(field);
    const wrap = h("div", "sf-field");
    wrap.setAttribute("data-field", field);
    const lbl = t("label", labelText, { className: "sf-label" });
    const forId = labelFor ?? control.id;
    if (forId) lbl.setAttribute("for", forId);
    wrap.append(lbl, control);
    if (extra !== undefined) wrap.append(extra);
    const err = fieldErrors[field];
    if (err) {
      const eEl = t("p", err, { className: "sf-field-err" });
      eEl.setAttribute("data-field-err", field);
      wrap.append(eEl);
    }
    return wrap;
  }

  /**
   * Creates a Drafting-Line numbered section header + body (`01 · IDENTITY`, etc.).
   * @param {string} index
   * @param {string} title
   * @param {HTMLElement[]} children
   */
  function makeSection(index, title, children) {
    const sec = h("div", "sf-section");
    const head = h("div", "sf-sec-head");
    head.append(
      t("span", index, { className: "sf-sec-idx mono" }),
      t("span", title, { className: "sf-sec-title mono" }),
      h("span", "sf-sec-rule"),
    );
    sec.append(head, ...children);
    return sec;
  }

  /**
   * Builds a custom Drafting-Line Porcelain picker backed by a synced `.sr-only-sel` `<select>`
   * so visual styling avoids OS native select widgets while keeping exact `<select>` IDs and
   * programmatic `change` events compatible with keyboard/test automation.
   * @param {{
   *   id: string,
   *   options: DropdownOption[],
   *   value: string,
   *   onChange: (value: string) => void,
   * }} cfg
   */
  function buildDraftingSelect(cfg) {
    const wrap = h("div", "sf-select-wrap");
    const sel = document.createElement("select");
    sel.id = cfg.id;
    sel.className = "sr-only-sel";
    sel.tabIndex = -1;
    sel.setAttribute("aria-hidden", "true");
    for (const optItem of cfg.options) {
      const opt = document.createElement("option");
      opt.value = optItem.value;
      opt.textContent = optItem.badge ? `${optItem.label} (${optItem.badge})` : optItem.label;
      opt.selected = optItem.value === cfg.value;
      sel.append(opt);
    }

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = `${cfg.id}-btn`;
    trigger.className = "sf-select-btn";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");

    const valWrap = h("span", "sf-select-val-wrap");
    const valLbl = t("span", "", { className: "sf-select-val" });
    const valBadge = t("span", "", { className: "sf-select-tag mono" });
    valWrap.append(valLbl, valBadge);
    const chev = h("span", "sf-chev");
    chev.append(iconEl(document, "chevron-down", { size: 12 }));
    trigger.append(valWrap, chev);

    /** @param {string} v */
    const syncTrigger = (v) => {
      const matched = cfg.options.find((o) => o.value === v) ?? cfg.options[0];
      valLbl.textContent = matched?.label ?? v;
      const badge = matched?.badge ?? "";
      valBadge.textContent = badge;
      valBadge.hidden = badge === "";
      trigger.title = matched?.title ?? matched?.sub ?? matched?.label ?? "";
    };
    syncTrigger(cfg.value);

    sel.addEventListener("change", () => {
      syncTrigger(sel.value);
      cfg.onChange(sel.value);
    });

    const openMenu = () => {
      openDropdown({
        id: cfg.id,
        anchor: trigger,
        trigger,
        items: cfg.options,
        selectedValue: sel.value,
        onSelect: (nextVal) => {
          sel.value = nextVal;
          syncTrigger(nextVal);
          cfg.onChange(nextVal);
        },
      });
    };

    trigger.addEventListener("click", openMenu);
    trigger.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (activeDropdown?.id !== cfg.id) openMenu();
      }
    });

    wrap.append(sel, trigger);
    return { wrap, select: sel, trigger };
  }

  /**
   * Builds a Drafting-Line combobox (recessed text input + inline Porcelain dropdown trigger).
   * @param {{
   *   id: string,
   *   value: string,
   *   placeholder?: string,
   *   required?: boolean,
   *   mono?: boolean,
   *   leadingIcon?: string,
   *   options: DropdownOption[],
   *   buttonLabel?: string | undefined,
   *   buttonTitle?: string | undefined,
   *   emptyMessage?: string | undefined,
   *   onInput: (value: string) => void,
   * }} cfg
   */
  function buildDraftingCombobox(cfg) {
    const shell = h("div", "sf-combo");
    if (cfg.leadingIcon) {
      const lead = h("span", "sf-input-lead");
      lead.append(iconEl(document, cfg.leadingIcon, { size: 13 }));
      shell.append(lead);
    }
    const inp = document.createElement("input");
    inp.type = "text";
    inp.id = cfg.id;
    inp.value = cfg.value;
    if (cfg.mono) inp.className = "mono";
    if (cfg.required) inp.required = true;
    if (cfg.placeholder) inp.placeholder = cfg.placeholder;
    if (cfg.options.length > 0) {
      inp.setAttribute("role", "combobox");
      inp.setAttribute("aria-autocomplete", "list");
      inp.setAttribute("aria-expanded", "false");
    }
    shell.append(inp);

    /** @type {HTMLButtonElement | null} */
    let btn = null;
    const openCombo = (/** @type {boolean} */ filterWithInput) => {
      if (cfg.options.length === 0) return;
      openDropdown({
        id: cfg.id,
        anchor: shell,
        trigger: btn ?? inp,
        items: cfg.options,
        selectedValue: inp.value.trim(),
        combobox: true,
        filterInput: filterWithInput ? inp : null,
        emptyMessage: cfg.emptyMessage ?? "No saved match — keep typing to use your own value.",
        onSelect: (nextVal) => {
          inp.value = nextVal;
          cfg.onInput(nextVal);
          if (typeof inp.focus === "function") inp.focus();
        },
      });
    };

    if (cfg.options.length > 0) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = `${cfg.id}-btn`;
      btn.className = "sf-combo-btn";
      btn.setAttribute("aria-haspopup", "listbox");
      btn.setAttribute("aria-expanded", "false");
      btn.title = cfg.buttonTitle ?? "Choose from saved options";
      btn.setAttribute("aria-label", cfg.buttonTitle ?? "Choose from saved options");
      if (cfg.buttonLabel) {
        btn.append(t("span", cfg.buttonLabel, { className: "sf-combo-cnt mono" }));
      }
      const chev = h("span", "sf-chev");
      chev.append(iconEl(document, "chevron-down", { size: 11 }));
      btn.append(chev);
      btn.addEventListener("click", () => openCombo(false));
      shell.append(btn);
    }

    inp.addEventListener("input", () => {
      cfg.onInput(inp.value);
      if (activeDropdown?.id === cfg.id) {
        activeDropdown.selectedValue = inp.value.trim();
        activeDropdown.filterInput = inp;
        activeDropdown.hiIndex = -1;
        renderDropdownItems();
      }
    });
    inp.addEventListener("keydown", (e) => {
      if (
        (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        cfg.options.length > 0 &&
        activeDropdown?.id !== cfg.id
      ) {
        e.preventDefault();
        openCombo(false);
        if (activeDropdown !== null && activeDropdown.filtered.length > 0) {
          activeDropdown.hiIndex = e.key === "ArrowUp" ? activeDropdown.filtered.length - 1 : 0;
          syncDropdownHighlight();
        }
      }
    });

    return { shell, input: inp, button: btn };
  }

  /** @param {string} eyebrow @param {string} title @param {string} msg */
  function renderSheetMessage(eyebrow, title, msg) {
    closeActiveDropdown(false);
    const sheet = sheetEl();
    if (sheet === null) return;
    const foot = h("div", "prop-foot");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-subtle sm";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => closeSeatFormSheet());
    foot.append(closeBtn);
    sheet.replaceChildren(buildHeader(eyebrow, title), t("p", msg, { className: "sf-note" }), foot);
  }

  /** @param {string} msg */
  function renderUnavailable(msg) {
    renderSheetMessage("NEW SEAT", "New seat", msg);
  }

  function renderForm() {
    closeActiveDropdown(false);
    const sheet = sheetEl();
    if (sheet === null || choices === null) return;
    renderedFields = new Set();
    const hc = selectedHostChoice();
    if (hc === null) {
      renderUnavailable(
        "No supported host accounts are configured on this computer yet. Add one in a terminal (for example, batolin account add or batolin start) and try again.",
      );
      return;
    }
    const acct = selectedAccountChoice(hc);

    const form = document.createElement("form");
    form.className = "sf-form";
    form.id = "seat-form";

    const lineOptions = (page.lineOrder ?? []).map((/** @type {string} */ ln) => ({
      value: ln,
      label: ln,
    }));
    const lineCombo = buildDraftingCombobox({
      id: "sf-line",
      value: draft.line,
      placeholder: "default",
      mono: true,
      options: lineOptions,
      buttonTitle: "Choose an existing line",
      emptyMessage: "New line name — will be created if needed.",
      onInput: (val) => {
        draft.line = val;
        updateTermCmd();
      },
    });

    const nameShell = h("div", "sf-input-wrap");
    nameShell.append(t("span", "@", { className: "sf-input-prefix mono" }));
    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.id = "sf-name";
    nameInp.className = "mono";
    nameInp.required = true;
    nameInp.placeholder = "dev, qa, review";
    nameInp.value = draft.name;
    nameInp.addEventListener("input", () => {
      draft.name = nameInp.value;
      delete fieldErrors["name"];
      updateTermCmd();
    });
    nameShell.append(nameInp);

    const hostPicker = buildDraftingSelect({
      id: "sf-host",
      value: hc.host,
      options: choices.hosts.map((hItem) => ({
        value: hItem.host,
        label: hItem.host,
        badge: hItem.accounts.length > 1 ? `${hItem.accounts.length} accts` : undefined,
      })),
      onChange: (nextHost) => {
        const next = choices?.hosts.find((x) => x.host === nextHost);
        if (next !== undefined) {
          applyHostDefaults(next);
          fieldErrors = {};
          renderForm();
        }
      },
    });

    const acctOptions = hc.accounts.map((aItem) => {
      const val = aItem.config_dir ?? "";
      if (aItem.config_dir === null) {
        return {
          value: val,
          label: aItem.label ? `${quoted(aItem.label)} (single login)` : "Default login",
        };
      }
      const fullPath = visible(aItem.config_dir);
      if (aItem.label) {
        return {
          value: val,
          label: quoted(aItem.label),
          sub: fullPath,
          title: fullPath,
        };
      }
      return {
        value: val,
        label: fullPath,
        title: fullPath,
      };
    });
    const acctPicker = buildDraftingSelect({
      id: "sf-account",
      value: draft.account,
      options: acctOptions,
      onChange: (nextAcctVal) => {
        draft.account = nextAcctVal;
        const nextAcct = selectedAccountChoice(hc);
        if (hostSupportsProfile(hc, hc.host)) {
          draft.profile = nextAcct?.profiles?.[0] ?? "batolin";
        }
        renderForm();
      },
    });
    const acctNote =
      acct?.allows_batolin === false
        ? t(
            "p",
            hc.host === "claude-code"
              ? "This Claude Code account has not pre-allowed batolin commands. Sessions started from this page will pause and ask before replying."
              : "This account has not pre-allowed batolin commands. Sessions started from this page will pause and ask before replying.",
            { className: "sf-warn" },
          )
        : undefined;

    const dirOptions = choices.directories.map((d) => {
      const split = splitDirectoryLabel(d);
      return {
        value: d,
        label: split.name,
        sub: split.path,
        title: split.path,
      };
    });
    const cwdCombo = buildDraftingCombobox({
      id: "sf-cwd",
      value: draft.cwd,
      placeholder: "/absolute/path/to/repo",
      required: true,
      mono: true,
      leadingIcon: "folder",
      options: dirOptions,
      buttonLabel: dirOptions.length > 0 ? String(dirOptions.length) : undefined,
      buttonTitle: `Choose from ${dirOptions.length} saved directories`,
      emptyMessage: "No saved directory matches — keep typing to use a custom path.",
      onInput: (val) => {
        draft.cwd = val;
        delete fieldErrors["cwd"];
        updateTermCmd();
      },
    });

    const runPicker = buildDraftingSelect({
      id: "sf-run",
      value: draft.run,
      options: [
        { value: "on_message", label: "When a message arrives", badge: "on_message" },
        { value: "manual", label: "Only when you press Start", badge: "manual" },
      ],
      onChange: (nextRun) => {
        draft.run = nextRun === "manual" ? "manual" : "on_message";
        updateTermCmd();
      },
    });
    const runHint = t("p", "always cannot be set from the page; use the terminal command below.", {
      className: "sf-hint",
    });

    /** @type {DropdownOption[]} */
    const modeOptions = [];
    if (!hc.mode_required) {
      modeOptions.push({
        value: "",
        label: "Account / profile default",
        badge: "default",
      });
    }
    for (const m of hc.permission_modes) {
      modeOptions.push({ value: m, label: m });
    }
    const modePicker = buildDraftingSelect({
      id: "sf-permission-mode",
      value: draft.permission_mode,
      options: modeOptions,
      onChange: (nextMode) => {
        draft.permission_mode = nextMode;
        updateTermCmd();
      },
    });
    const modeNote = t(
      "p",
      hc.mode_required
        ? 'Say how much it asks. "manual" asks every time.'
        : "This host has no mode that asks you each time; leaving default writes no mode, and batolin does not guarantee it will ask.",
      { className: hc.mode_required ? "sf-hint" : "sf-warn" },
    );

    /** @type {HTMLElement[]} */
    const cwdHints = [];
    if (choices.directories.length === 0) {
      cwdHints.push(
        t("p", "Type an absolute path (the page cannot browse your disk).", {
          className: "sf-hint",
        }),
      );
    }
    if (hc.host === "codex") {
      cwdHints.push(t("p", "Codex runs only in a git repository.", { className: "sf-hint" }));
    }
    const cwdExtra = cwdHints.length > 0 ? h("div", "sf-cwd-extra") : undefined;
    if (cwdExtra !== undefined) cwdExtra.append(...cwdHints);

    const idGrid = h("div", "sf-grid");
    idGrid.append(
      makeField("line", "Line", lineCombo.shell, undefined, "sf-line"),
      makeField("name", "Seat name", nameShell, undefined, "sf-name"),
    );

    const runtimeGrid = h("div", "sf-grid");
    runtimeGrid.append(
      makeField("host", "Host", hostPicker.wrap, undefined, "sf-host-btn"),
      makeField("account", "Account", acctPicker.wrap, undefined, "sf-account-btn"),
    );

    /** @type {HTMLElement[]} */
    const runtimeRows = [runtimeGrid];
    if (acctNote !== undefined) runtimeRows.push(acctNote);
    runtimeRows.push(makeField("cwd", "Working directory", cwdCombo.shell, cwdExtra, "sf-cwd"));

    const hasProfile = hostSupportsProfile(hc, hc.host);
    const hasProvider = hostSupportsOption(hc, "provider", hc.host);
    const hasModel = hostSupportsOption(hc, "model", hc.host);
    if (hasProfile) {
      const profList = acct?.profiles ?? [];
      const profCombo = buildDraftingCombobox({
        id: "sf-profile",
        value: draft.profile,
        placeholder: "batolin",
        mono: true,
        options: profList.map((p) => ({ value: p, label: p })),
        buttonTitle: "Choose a dsh profile",
        onInput: (val) => {
          draft.profile = val;
          updateTermCmd();
        },
      });
      const profExtra =
        profList.length === 0 && hc.host === "dsh"
          ? t(
              "p",
              "No dsh profile found on this account yet. Create one in a terminal with: batolin start --dsh-seat-profile",
              { className: "sf-warn" },
            )
          : undefined;
      runtimeRows.push(
        makeField(
          "profile",
          hc.host === "dsh" ? "dsh profile" : "Profile",
          profCombo.shell,
          profExtra,
          "sf-profile",
        ),
      );
    }
    if (hasProvider || hasModel) {
      const optWrap = hasProvider && hasModel ? h("div", "sf-grid") : null;
      if (hasProvider) {
        const provCombo = buildDraftingCombobox({
          id: "sf-provider",
          value: draft.provider,
          placeholder: hc.host === "dsh" ? "dsh provider name" : "Optional provider name",
          mono: true,
          options: (hc.options["provider"] ?? []).map((p) => ({ value: p, label: p })),
          buttonTitle: "Choose a provider",
          onInput: (val) => {
            draft.provider = val;
            updateTermCmd();
          },
        });
        const provField = makeField(
          "provider",
          hc.host === "dsh" ? "dsh provider" : "Provider (optional)",
          provCombo.shell,
          undefined,
          "sf-provider",
        );
        if (optWrap !== null) optWrap.append(provField);
        else runtimeRows.push(provField);
      }
      if (hasModel) {
        const modelCombo = buildDraftingCombobox({
          id: "sf-model",
          value: draft.model,
          placeholder: hc.host === "dsh" ? "dsh model name" : "Optional model name",
          mono: true,
          options: (hc.options["model"] ?? []).map((m) => ({ value: m, label: m })),
          buttonTitle: "Choose a model",
          onInput: (val) => {
            draft.model = val;
            updateTermCmd();
          },
        });
        const modelField = makeField(
          "model",
          hc.host === "dsh" ? "dsh model" : "Model (optional)",
          modelCombo.shell,
          undefined,
          "sf-model",
        );
        if (optWrap !== null) optWrap.append(modelField);
        else runtimeRows.push(modelField);
      }
      if (optWrap !== null) runtimeRows.push(optWrap);
    }

    const promptInp = document.createElement("textarea");
    promptInp.id = "sf-prompt";
    promptInp.rows = 2;
    promptInp.placeholder = "Optional initial prompt (max 8 KiB)";
    promptInp.value = draft.prompt;
    promptInp.addEventListener("input", () => {
      draft.prompt = promptInp.value;
      updateTermCmd();
    });

    form.append(
      makeSection("01", "IDENTITY", [idGrid]),
      makeSection("02", "RUNTIME", runtimeRows),
      makeSection("03", "POLICY", [
        makeField("run", "When it runs", runPicker.wrap, runHint, "sf-run-btn"),
        makeField(
          "permission_mode",
          "Permission mode",
          modePicker.wrap,
          modeNote,
          "sf-permission-mode-btn",
        ),
        makeField("prompt", "Initial prompt (optional)", promptInp),
      ]),
    );

    // Surface every error whose target field is unknown or not rendered for the active host.
    for (const [k, msg] of Object.entries(fieldErrors)) {
      if (!msg || renderedFields.has(k)) continue;
      const formErr = t("p", msg, { className: "sf-field-err" });
      formErr.setAttribute("data-field-err", k);
      form.append(formErr);
    }

    // Terminal command helper for anything outside page guardrails (opt-in checkboxes only)
    const termBox = document.createElement("details");
    termBox.className = "sf-term-box";
    const termSummary = document.createElement("summary");
    termSummary.className = "sf-term-summary";
    termSummary.append(
      iconEl(document, "terminal", { size: 12 }),
      t("span", "Need always, custom start command, or skip-prompts mode?"),
      h("span", "sf-term-chev"),
    );
    termSummary.lastElementChild?.append(iconEl(document, "chevron-down", { size: 11 }));
    const termInner = h("div", "sf-term-inner");
    termInner.append(
      t("p", "Check only what you want to change in the terminal:", { className: "sf-hint" }),
    );
    const optGrid = h("div", "sf-term-opts");
    const makeOptChk = (/** @type {keyof typeof termOpts} */ key, /** @type {string} */ label) => {
      const lbl = h("label", "radio-inline");
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = termOpts[key];
      chk.setAttribute("data-term-opt", key);
      chk.addEventListener("change", () => {
        termOpts[key] = chk.checked;
        updateTermCmd();
      });
      lbl.append(chk, t("span", label));
      return lbl;
    };
    optGrid.append(
      makeOptChk("runAlways", "Run always (--run always)"),
      makeOptChk("skipPrompts", "Skip prompts (--permission-mode)"),
      makeOptChk("customArgv", "Custom start command (--)"),
      makeOptChk("replace", "Replace existing (--replace)"),
    );
    const initialCmd = buildTerminalAddCommand(draft, { ...termOpts, hostChoice: hc });
    const termCmd = t("pre", initialCmd.command, {
      className: "sf-term-cmd mono",
    });
    termCmd.id = "sf-term-cmd";
    const termPlaceholderNote = t("p", initialCmd.placeholderNote ?? "", { className: "sf-hint" });
    termPlaceholderNote.id = "sf-term-placeholder-note";
    termPlaceholderNote.hidden = initialCmd.placeholderNote === null;
    const termPromptNote = t("p", initialCmd.promptNote ?? "", { className: "sf-hint" });
    termPromptNote.id = "sf-term-prompt-note";
    termPromptNote.hidden = initialCmd.promptNote === null;
    const copyCmdBtn = document.createElement("button");
    copyCmdBtn.type = "button";
    copyCmdBtn.className = "btn-subtle sm";
    copyCmdBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "Copy command"));
    copyCmdBtn.addEventListener("click", () => {
      deps.copyText(termCmd.textContent ?? "", copyCmdBtn);
    });
    termInner.append(optGrid, termCmd, termPlaceholderNote, termPromptNote, copyCmdBtn);
    termBox.append(termSummary, termInner);
    form.append(termBox);

    function updateTermCmd() {
      hasSavedDraft = true;
      const next = buildTerminalAddCommand(draft, { ...termOpts, hostChoice: hc });
      termCmd.textContent = next.command;
      termPlaceholderNote.textContent = next.placeholderNote ?? "";
      termPlaceholderNote.hidden = next.placeholderNote === null;
      termPromptNote.textContent = next.promptNote ?? "";
      termPromptNote.hidden = next.promptNote === null;
    }

    const foot = h("div", "prop-foot");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "sf-cancel-btn";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => closeSeatFormSheet(true, { clearDraft: true }));
    const previewBtn = document.createElement("button");
    previewBtn.type = "submit";
    previewBtn.id = "sf-preview-btn";
    previewBtn.className = "btn-gold sm";
    previewBtn.disabled = busy;
    previewBtn.textContent = busy ? "Checking…" : "Next: look it over";
    foot.append(cancelBtn, previewBtn);
    form.append(foot);

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void runAddCheck();
    });

    sheet.replaceChildren(buildHeader("NEW SEAT", "New seat"), form);
  }

  async function runAddCheck() {
    if (!open || busy || writing) return;
    const mySeq = openSeq;
    const hc = selectedHostChoice();
    const params = buildSeatAddParams(draft, hc);
    busy = true;
    fieldErrors = {};
    renderForm();
    try {
      const r = await deps.ask("seat.add", { ...params, check: true }, String(params["line"]));
      if (!open || mySeq !== openSeq) return;
      // Clear busy before rendering so error/refusal states immediately re-enable the button.
      busy = false;
      if (!r.ok) {
        if (r.error.code === "not_listed") {
          renderUnavailable("Declaring seats from the page is not available on this UI process.");
          return;
        }
        const mapped = mapSeatAddErrorField(r.error);
        fieldErrors = { [mapped.field]: mapped.message };
        renderForm();
        return;
      }
      const res = /** @type {{ declaration?: unknown, sha256?: unknown }} */ (r.result ?? {});
      const sha256 = typeof res.sha256 === "string" ? res.sha256 : "";
      if (sha256 === "" || res.declaration === undefined) {
        fieldErrors = { form: "Unrecognized seat.add check response." };
        renderForm();
        return;
      }
      renderAddConfirm(params, res.declaration, sha256, hc, false);
    } catch (err) {
      if (!open || mySeq !== openSeq) return;
      busy = false;
      fieldErrors = {
        form: err instanceof Error ? err.message : "Could not check seat declaration.",
      };
      renderForm();
    } finally {
      if (mySeq === openSeq) busy = false;
    }
  }

  /**
   * @param {Record<string, unknown>} params
   * @param {unknown} declaration
   * @param {string} sha256
   * @param {HostChoice | null} hc
   * @param {boolean} reloadedAfterChange
   */
  function renderAddConfirm(params, declaration, sha256, hc, reloadedAfterChange) {
    closeActiveDropdown(false);
    const sheet = sheetEl();
    if (sheet === null) return;
    const acct = selectedAccountChoice(hc);
    const meta = h("div", "confirm-lines");
    meta.append(t("p", "Seat to declare:", { className: "confirm-label" }));
    meta.append(quotedNameLine(`${String(params["line"])}:${String(params["name"])}`));
    meta.append(t("p", "Working directory:", { className: "confirm-label" }));
    meta.append(quotedNameLine(String(params["cwd"])));
    if (acct?.label) {
      meta.append(t("p", "Account:", { className: "confirm-label" }));
      meta.append(quotedNameLine(acct.label));
    }

    const body = h("div", "sf-confirm");
    if (reloadedAfterChange) {
      body.append(
        t(
          "p",
          "config.json changed since the last preview. Review this updated declaration before confirming.",
          { className: "sf-warn" },
        ),
      );
    }
    body.append(meta);
    if (acct?.allows_batolin === false) {
      body.append(
        t(
          "p",
          hc?.host === "claude-code"
            ? "This Claude Code account has not pre-allowed batolin commands; the seat will pause and ask before replying."
            : "This account has not pre-allowed batolin commands; the seat will pause and ask before replying.",
          { className: "sf-warn" },
        ),
      );
    }
    if (hc !== null && !hc.mode_required) {
      body.append(
        t(
          "p",
          params["permission_mode"]
            ? `This host has no mode that asks you each time; commands allowed in "${String(params["permission_mode"])}" run without asking.`
            : "This host has no mode that asks you each time. No permission mode is written; this seat uses the host, account, or profile default, and batolin does not guarantee it will ask.",
          { className: "sf-warn" },
        ),
      );
    }
    body.append(
      t("p", "Exact entry to write to config.json:", { className: "sf-label" }),
      renderDeclarationBlock(declaration),
    );

    const renderSeq = openSeq;
    const foot = h("div", "prop-foot");
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn-subtle sm";
    backBtn.textContent = "Back";
    backBtn.addEventListener("click", () => {
      if (!open || openSeq !== renderSeq || busy || writing) return;
      renderForm();
    });
    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.id = "sf-confirm-add-btn";
    confirmBtn.className = "btn-gold sm";
    confirmBtn.textContent = "Declare seat";
    confirmBtn.addEventListener("click", async () => {
      if (!open || openSeq !== renderSeq || busy || writing) return;
      const mySeq = openSeq;
      busy = true;
      writing = true;
      backBtn.disabled = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Writing…";
      try {
        const wr = await deps.ask("seat.add", { ...params, sha256 }, String(params["line"]));
        if (!open || mySeq !== openSeq) return;
        if (!wr.ok) {
          if (wr.error.code === "file_changed") {
            const re = await deps.ask(
              "seat.add",
              { ...params, check: true },
              String(params["line"]),
            );
            if (!open || mySeq !== openSeq) return;
            if (re.ok) {
              const rr = /** @type {{ declaration?: unknown, sha256?: unknown }} */ (
                re.result ?? {}
              );
              if (typeof rr.sha256 === "string" && rr.declaration !== undefined) {
                writing = false;
                busy = false;
                renderAddConfirm(params, rr.declaration, rr.sha256, hc, true);
                return;
              }
            }
          }
          writing = false;
          busy = false;
          const mapped = mapSeatAddErrorField(wr.error);
          fieldErrors = { [mapped.field]: mapped.message };
          renderForm();
          return;
        }
        const seatLine = String(params["line"]);
        const seatName = String(params["name"]);
        const seatRun = params["run"] === "manual" ? "manual" : "on_message";
        const nextHint =
          seatRun === "manual" ? "Press Start to run it." : "It starts when a message arrives.";
        writing = false;
        busy = false;
        closeSeatFormSheet(true, { clearDraft: true, force: true });
        deps.showReceipt(`Added ${seatLine}:${seatName}. ${nextHint}`);
        if (deps.onSeatCreated !== undefined) {
          await deps.onSeatCreated(seatLine, seatName, seatRun);
        } else {
          await deps.onLinesChanged();
        }
      } catch (err) {
        if (!open || mySeq !== openSeq) return;
        writing = false;
        busy = false;
        fieldErrors = {
          form: err instanceof Error ? err.message : "Could not write seat declaration.",
        };
        renderForm();
      } finally {
        if (mySeq === openSeq) {
          writing = false;
          busy = false;
          backBtn.disabled = false;
        }
      }
    });
    foot.append(backBtn, confirmBtn);
    sheet.replaceChildren(buildHeader("CONFIRM", "New seat"), body, foot);
  }

  /** @param {{ line?: string }} [opts] */
  async function openNewSeatSheet(opts = {}) {
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet === null || backdrop === null) return;
    const mySeq = ++openSeq;
    lastFocus = deps.captureFocusTarget();
    open = true;
    busy = false;
    writing = false;
    fieldErrors = {};
    if (!hasSavedDraft) {
      draft = emptyDraft(opts.line || page.line || "default");
      termOpts = { runAlways: false, skipPrompts: false, customArgv: false, replace: false };
    }
    sheet.replaceChildren(
      buildHeader("NEW SEAT", "New seat"),
      t("p", "Loading available hosts and accounts…", { className: "sf-note" }),
    );
    showOverlaySurface(sheet, backdrop);
    const r = await deps.ask("seat.choices", {});
    if (!open || mySeq !== openSeq) return;
    if (!r.ok) {
      if (r.error.code === "not_listed") {
        renderUnavailable(
          "Adding seats from the page is not available on this UI process yet. Use batolin seat add in a terminal.",
        );
      } else {
        renderUnavailable(`Could not load seat choices (${r.error.message || r.error.code}).`);
      }
      return;
    }
    const raw = /** @type {SeatChoices} */ (r.result ?? { hosts: [], directories: [] });
    choices = {
      hosts: Array.isArray(raw.hosts) ? raw.hosts : [],
      directories: Array.isArray(raw.directories) ? raw.directories : [],
    };
    const matchedHost = choices.hosts.find((x) => x.host === draft.host);
    if (matchedHost === undefined) {
      const firstHost = choices.hosts[0];
      if (firstHost !== undefined) {
        applyHostDefaults(firstHost);
        if (draft.cwd === "" && choices.directories.length === 1) {
          draft.cwd = choices.directories[0] ?? "";
        }
      }
    }
    renderForm();
  }

  /**
   * @param {string} line
   * @param {string} name
   * @param {SeatNowLike & { sha256: string }} now
   * @param {boolean} reloadedAfterChange
   * @param {boolean} [isStarHub]
   */
  function renderRemoveConfirm(line, name, now, reloadedAfterChange, isStarHub = false) {
    closeActiveDropdown(false);
    const sheet = sheetEl();
    if (sheet === null) return;
    const body = h("div", "sf-confirm");
    if (reloadedAfterChange) {
      body.append(
        t(
          "p",
          "config.json changed since the last preview. Review this updated impact before removing.",
          { className: "sf-warn" },
        ),
      );
    }
    body.append(
      t(
        "p",
        now.drops_at !== null
          ? "Seat already removed from config.json:"
          : "Declared seat to remove:",
        { className: "confirm-label" },
      ),
    );
    body.append(quotedNameLine(`${line}:${name}`));
    const list = document.createElement("ul");
    list.className = "confirm-impact-list";
    for (const item of describeSeatRemovalImpact(line, name, now)) {
      const li = h("li", "confirm-impact-item");
      li.append(t("span", item.text));
      if (item.quotedName !== undefined) {
        li.append(t("p", item.quotedName, { className: "confirm-quoted-name mono" }));
      }
      list.append(li);
    }
    if (isStarHub) {
      const starLi = h("li", "confirm-impact-item");
      starLi.append(
        t("span", `It is the seat every other writes to on line ${line} (star, in its rules).`),
      );
      list.append(starLi);
    }
    body.append(list);

    const renderSeq = openSeq;
    const foot = h("div", "prop-foot");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => closeSeatFormSheet());
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.id = "sf-confirm-remove-btn";
    rmBtn.className = "btn-danger sm";
    rmBtn.textContent = "Remove declaration";
    rmBtn.addEventListener("click", async () => {
      if (!open || openSeq !== renderSeq || busy || writing) return;
      const mySeq = openSeq;
      busy = true;
      writing = true;
      cancelBtn.disabled = true;
      rmBtn.disabled = true;
      rmBtn.textContent = "Removing…";
      try {
        const wr = await deps.ask("seat.remove", { line, name, sha256: now.sha256 }, line);
        if (!open || mySeq !== openSeq) return;
        if (!wr.ok) {
          if (wr.error.code === "file_changed") {
            const re = await deps.ask("seat.remove", { line, name, check: true }, line);
            if (!open || mySeq !== openSeq) return;
            if (re.ok) {
              const rr = /** @type {SeatNowLike & { sha256?: string }} */ (re.result ?? {});
              if (typeof rr.sha256 === "string") {
                writing = false;
                busy = false;
                renderRemoveConfirm(line, name, { ...rr, sha256: rr.sha256 }, true, isStarHub);
                return;
              }
            }
          }
          writing = false;
          busy = false;
          deps.showReceipt(`Remove failed (${wr.error.message || wr.error.code})`, true);
          closeSeatFormSheet(true, { force: true });
          return;
        }
        writing = false;
        busy = false;
        const stays = Boolean(/** @type {{ stays?: unknown }} */ (wr.result)?.stays);
        closeSeatFormSheet(true, { force: true });
        deps.onSeatRemoved(line, name, stays);
        deps.showReceipt(`Removed declaration ${line}:${name}`);
        await deps.onLinesChanged();
      } catch (err) {
        if (!open || mySeq !== openSeq) return;
        writing = false;
        busy = false;
        renderSheetMessage(
          "REMOVE SEAT",
          "Cannot remove seat",
          err instanceof Error ? err.message : "Could not remove seat declaration.",
        );
      } finally {
        if (mySeq === openSeq) {
          writing = false;
          busy = false;
          cancelBtn.disabled = false;
        }
      }
    });
    foot.append(cancelBtn, rmBtn);
    sheet.replaceChildren(
      buildHeader(
        "CONFIRM REMOVAL",
        now.drops_at !== null ? "Remove seat now?" : "Remove declared seat?",
      ),
      body,
      foot,
    );
  }

  /** @param {string} seat @param {string} line */
  async function openRemoveSeatSheet(seat, line) {
    const targetLine = line || page.line || "default";
    const sheet = sheetEl();
    const backdrop = backdropEl();
    if (sheet === null || backdrop === null) return;
    const mySeq = ++openSeq;
    lastFocus = deps.captureFocusTarget();
    open = true;
    busy = false;
    writing = false;
    sheet.replaceChildren(
      buildHeader("REMOVE SEAT", "Remove declared seat?"),
      t("p", "Checking what will change…", { className: "sf-note" }),
    );
    showOverlaySurface(sheet, backdrop);
    const [r, rulesRes] = await Promise.all([
      deps.ask("seat.remove", { line: targetLine, name: seat, check: true }, targetLine),
      deps.ask("rules.show", { line: targetLine }, targetLine).catch(() => null),
    ]);
    if (!open || mySeq !== openSeq) return;
    if (!r.ok) {
      const msg =
        r.error.code === "not_listed"
          ? "Removing declarations from the page is not available on this UI process yet."
          : r.error.message || `Could not check removal (${r.error.code}).`;
      renderSheetMessage(
        "REMOVE SEAT",
        r.error.code === "not_found" ? "Nothing to remove" : "Cannot remove seat",
        msg,
      );
      return;
    }
    const res = /** @type {SeatNowLike & { sha256?: string }} */ (r.result ?? {});
    if (typeof res.sha256 !== "string" || res.sha256 === "") {
      renderSheetMessage(
        "REMOVE SEAT",
        "Cannot remove seat",
        "Unrecognized seat.remove check response.",
      );
      return;
    }
    const starHub = rulesRes?.ok
      ? /** @type {{ rules?: { star?: { hub?: unknown } | null } | null } | null | undefined} */ (
          rulesRes.result
        )?.rules?.star?.hub
      : null;
    renderRemoveConfirm(targetLine, seat, { ...res, sha256: res.sha256 }, false, starHub === seat);
  }

  return {
    openNewSeatSheet,
    openRemoveSeatSheet,
    closeSeatFormSheet,
    isSeatFormOpen,
    isSeatFormWriting,
  };
}
