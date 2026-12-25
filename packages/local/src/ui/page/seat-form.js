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

  /** @param {boolean} [restoreFocus] @param {{ clearDraft?: boolean, force?: boolean }} [opts] */
  function closeSeatFormSheet(restoreFocus = true, opts = {}) {
    if (writing && opts.force !== true) return;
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
      hideOverlaySurface(sheet, backdrop, { immediate: true });
      sheet.replaceChildren();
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

  /** @param {string} field @param {HTMLElement} control @param {string} labelText @param {HTMLElement} [extra] */
  function makeField(field, labelText, control, extra) {
    renderedFields.add(field);
    const wrap = h("div", "sf-field");
    wrap.setAttribute("data-field", field);
    const lbl = t("label", labelText, { className: "sf-label" });
    if (control.id) lbl.setAttribute("for", control.id);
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

  /** @param {string} eyebrow @param {string} title @param {string} msg */
  function renderSheetMessage(eyebrow, title, msg) {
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

  function renderUnavailable(msg) {
    renderSheetMessage("NEW SEAT", "New seat", msg);
  }

  function renderForm() {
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

    const lineInp = document.createElement("input");
    lineInp.type = "text";
    lineInp.id = "sf-line";
    lineInp.value = draft.line;
    lineInp.setAttribute("list", "sf-line-list");
    lineInp.addEventListener("input", () => {
      draft.line = lineInp.value;
      updateTermCmd();
    });
    const lineList = document.createElement("datalist");
    lineList.id = "sf-line-list";
    for (const ln of page.lineOrder ?? []) {
      const opt = document.createElement("option");
      opt.value = ln;
      lineList.append(opt);
    }

    const nameInp = document.createElement("input");
    nameInp.type = "text";
    nameInp.id = "sf-name";
    nameInp.required = true;
    nameInp.placeholder = "e.g. dev, qa, review";
    nameInp.value = draft.name;
    nameInp.addEventListener("input", () => {
      draft.name = nameInp.value;
      delete fieldErrors["name"];
      updateTermCmd();
    });

    const hostSel = document.createElement("select");
    hostSel.id = "sf-host";
    for (const hItem of choices.hosts) {
      const opt = document.createElement("option");
      opt.value = hItem.host;
      opt.textContent = hItem.host;
      opt.selected = hItem.host === hc.host;
      hostSel.append(opt);
    }
    hostSel.addEventListener("change", () => {
      const next = choices?.hosts.find((x) => x.host === hostSel.value);
      if (next !== undefined) {
        applyHostDefaults(next);
        fieldErrors = {};
        renderForm();
      }
    });

    const acctSel = document.createElement("select");
    acctSel.id = "sf-account";
    for (const aItem of hc.accounts) {
      const opt = document.createElement("option");
      opt.value = aItem.config_dir ?? "";
      opt.textContent =
        aItem.config_dir === null
          ? aItem.label
            ? `${quoted(aItem.label)} (single login)`
            : "Default login"
          : aItem.label
            ? `${quoted(aItem.label)} — ${aItem.config_dir}`
            : aItem.config_dir;
      opt.selected = (aItem.config_dir ?? "") === draft.account;
      acctSel.append(opt);
    }
    acctSel.addEventListener("change", () => {
      draft.account = acctSel.value;
      const nextAcct = selectedAccountChoice(hc);
      if (hostSupportsProfile(hc, hc.host)) {
        draft.profile = nextAcct?.profiles?.[0] ?? "batolin";
      }
      renderForm();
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

    const cwdInp = document.createElement("input");
    cwdInp.type = "text";
    cwdInp.id = "sf-cwd";
    cwdInp.required = true;
    cwdInp.placeholder = "/absolute/path/to/repo";
    cwdInp.value = draft.cwd;
    cwdInp.setAttribute("list", "sf-dir-list");
    cwdInp.addEventListener("input", () => {
      draft.cwd = cwdInp.value;
      delete fieldErrors["cwd"];
      updateTermCmd();
    });
    const dirList = document.createElement("datalist");
    dirList.id = "sf-dir-list";
    for (const d of choices.directories) {
      const opt = document.createElement("option");
      opt.value = d;
      dirList.append(opt);
    }
    const dirHelp =
      choices.directories.length > 0
        ? h("div", "sf-dir-chips")
        : t("p", "Type an absolute path (the page cannot browse your disk).", {
            className: "sf-hint",
          });
    if (choices.directories.length > 0) {
      dirHelp.append(t("span", "Used by declared seats:", { className: "sf-hint" }));
      for (const d of choices.directories.slice(0, 6)) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "sf-chip mono";
        chip.textContent = visible(d);
        chip.addEventListener("click", () => {
          draft.cwd = d;
          cwdInp.value = d;
          delete fieldErrors["cwd"];
          updateTermCmd();
        });
        dirHelp.append(chip);
      }
    }

    const runSel = document.createElement("select");
    runSel.id = "sf-run";
    for (const [val, lbl] of [
      ["on_message", "When a message arrives (on_message)"],
      ["manual", "Only when you press Start (manual)"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = lbl;
      opt.selected = val === draft.run;
      runSel.append(opt);
    }
    runSel.addEventListener("change", () => {
      draft.run = runSel.value === "manual" ? "manual" : "on_message";
      updateTermCmd();
    });
    const runHint = t("p", "always cannot be set from the page; use the terminal command below.", {
      className: "sf-hint",
    });

    const modeSel = document.createElement("select");
    modeSel.id = "sf-permission-mode";
    if (!hc.mode_required) {
      const defOpt = document.createElement("option");
      defOpt.value = "";
      defOpt.textContent = "Account / profile default (no mode written)";
      defOpt.selected = draft.permission_mode === "";
      modeSel.append(defOpt);
    }
    for (const m of hc.permission_modes) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      opt.selected = draft.permission_mode === m;
      modeSel.append(opt);
    }
    modeSel.addEventListener("change", () => {
      draft.permission_mode = modeSel.value;
      updateTermCmd();
    });
    const modeNote = t(
      "p",
      hc.mode_required
        ? 'Say how much it asks. "manual" asks every time.'
        : "This host has no mode that asks you each time; leaving default writes no mode, and batolin does not guarantee it will ask.",
      { className: hc.mode_required ? "sf-hint" : "sf-warn" },
    );

    const cwdExtra = h("div", "sf-cwd-extra");
    cwdExtra.append(dirList, dirHelp);
    if (hc.host === "codex") {
      cwdExtra.append(t("p", "Codex runs only in a git repository.", { className: "sf-hint" }));
    }
    const grid = h("div", "sf-grid");
    grid.append(
      makeField("line", "Line", lineInp, lineList),
      makeField("name", "Seat name", nameInp),
      makeField("host", "Host", hostSel),
      makeField("account", "Account", acctSel, acctNote),
    );
    form.append(
      grid,
      makeField("cwd", "Working directory", cwdInp, cwdExtra),
      makeField("run", "When it runs", runSel, runHint),
      makeField("permission_mode", "Permission mode", modeSel, modeNote),
    );

    const hasProfile = hostSupportsProfile(hc, hc.host);
    const hasProvider = hostSupportsOption(hc, "provider", hc.host);
    const hasModel = hostSupportsOption(hc, "model", hc.host);
    if (hasProfile) {
      const profList = acct?.profiles ?? [];
      const profControl = document.createElement("input");
      profControl.type = "text";
      profControl.id = "sf-profile";
      profControl.value = draft.profile;
      profControl.placeholder = "batolin";
      profControl.setAttribute("list", "sf-profile-list");
      profControl.addEventListener("input", () => {
        draft.profile = profControl.value;
        updateTermCmd();
      });
      const profDl = document.createElement("datalist");
      profDl.id = "sf-profile-list";
      for (const p of profList) {
        const opt = document.createElement("option");
        opt.value = p;
        profDl.append(opt);
      }
      const profExtra = h("div", "");
      profExtra.append(profDl);
      if (profList.length === 0 && hc.host === "dsh") {
        profExtra.append(
          t(
            "p",
            "No dsh profile found on this account yet. Create one in a terminal with: batolin start --dsh-seat-profile",
            { className: "sf-warn" },
          ),
        );
      }
      form.append(
        makeField("profile", hc.host === "dsh" ? "dsh profile" : "Profile", profControl, profExtra),
      );
    }
    if (hasProvider || hasModel) {
      const optWrap = hasProvider && hasModel ? h("div", "sf-grid") : null;
      if (hasProvider) {
        const provInp = document.createElement("input");
        provInp.type = "text";
        provInp.id = "sf-provider";
        provInp.value = draft.provider;
        provInp.placeholder = hc.host === "dsh" ? "dsh provider name" : "Optional provider name";
        provInp.setAttribute("list", "sf-provider-list");
        provInp.addEventListener("input", () => {
          draft.provider = provInp.value;
          updateTermCmd();
        });
        const provDl = document.createElement("datalist");
        provDl.id = "sf-provider-list";
        for (const p of hc.options["provider"] ?? []) {
          const opt = document.createElement("option");
          opt.value = p;
          provDl.append(opt);
        }
        const provField = makeField(
          "provider",
          hc.host === "dsh" ? "dsh provider" : "Provider (optional)",
          provInp,
          provDl,
        );
        if (optWrap !== null) optWrap.append(provField);
        else form.append(provField);
      }
      if (hasModel) {
        const modelInp = document.createElement("input");
        modelInp.type = "text";
        modelInp.id = "sf-model";
        modelInp.value = draft.model;
        modelInp.placeholder = hc.host === "dsh" ? "dsh model name" : "Optional model name";
        modelInp.setAttribute("list", "sf-model-list");
        modelInp.addEventListener("input", () => {
          draft.model = modelInp.value;
          updateTermCmd();
        });
        const modelDl = document.createElement("datalist");
        modelDl.id = "sf-model-list";
        for (const m of hc.options["model"] ?? []) {
          const opt = document.createElement("option");
          opt.value = m;
          modelDl.append(opt);
        }
        const modelField = makeField(
          "model",
          hc.host === "dsh" ? "dsh model" : "Model (optional)",
          modelInp,
          modelDl,
        );
        if (optWrap !== null) optWrap.append(modelField);
        else form.append(modelField);
      }
      if (optWrap !== null) form.append(optWrap);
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
    form.append(makeField("prompt", "Initial prompt (optional)", promptInp));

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
    termBox.append(t("summary", "Need always, custom start command, or skip-prompts mode?"));
    termBox.append(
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
    termBox.append(optGrid, termCmd, termPlaceholderNote, termPromptNote, copyCmdBtn);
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
    if (busy) return;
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

    const foot = h("div", "prop-foot");
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn-subtle sm";
    backBtn.textContent = "Back";
    backBtn.addEventListener("click", () => renderForm());
    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.id = "sf-confirm-add-btn";
    confirmBtn.className = "btn-gold sm";
    confirmBtn.textContent = "Declare seat";
    confirmBtn.addEventListener("click", async () => {
      if (busy || writing) return;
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
        if (page.declaredSeatModes instanceof Map) {
          const wrDecl =
            wr.result !== null && typeof wr.result === "object"
              ? /** @type {{ declaration?: { start?: { permission_mode?: unknown } } }} */ (
                  wr.result
                ).declaration
              : undefined;
          const baseDecl =
            declaration !== null && typeof declaration === "object"
              ? /** @type {{ start?: { permission_mode?: unknown } }} */ (declaration)
              : undefined;
          const declMode = wrDecl?.start?.permission_mode ?? baseDecl?.start?.permission_mode;
          const recordedMode =
            typeof declMode === "string" && declMode !== ""
              ? declMode
              : typeof params["permission_mode"] === "string" && params["permission_mode"] !== ""
                ? params["permission_mode"]
                : null;
          page.declaredSeatModes.set(`${seatLine}\0${seatName}`, recordedMode);
        }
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
      if (busy || writing) return;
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
        if (page.declaredSeatModes instanceof Map) {
          page.declaredSeatModes.delete(`${line}\0${name}`);
        }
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
