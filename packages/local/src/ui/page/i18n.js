// Browser + Node dual-runtime localization engine for `batolin ui` (spec §4.13, decision 0054).
// Zero Node built-ins and zero bundler dependencies: served verbatim under strict CSP
// (`script-src 'self'`) and imported directly in Node by `test/words-ui.test.ts`.

/** @typedef {"en" | "zh"} Language */
/** @typedef {string | { readonly one: string, readonly other: string }} Entry */
/** @typedef {Record<string, Entry>} English */
/** @typedef {{ readonly ours: string }} Ours */
/** @typedef {Readonly<Record<string, string | number | Ours>>} Given */
/** @template {English} E @typedef {{ readonly [K in keyof E]: readonly [string, string] }} Chinese */

/** @type {Language} */
let currentLanguage = "en";

/**
 * Returns the active UI language (`"en"` or `"zh"`).
 * @returns {Language}
 */
export function getLanguage() {
  return currentLanguage;
}

/** Alias for `getLanguage()`. */
export const getUiLanguage = getLanguage;

/**
 * Sets the active UI language from `ui.info.language` (`"zh"` -> `"zh"`, anything else -> `"en"`).
 * @param {unknown} lang
 * @returns {Language}
 */
export function setLanguage(lang) {
  currentLanguage = lang === "zh" ? "zh" : "en";
  return currentLanguage;
}

/** Alias for `setLanguage()`. */
export const setUiLanguage = setLanguage;

/**
 * Marks a localized fragment as batolin's own text (from a catalogue): adjacent Han characters
 * join with no space in Chinese, whereas external values (paths, names, seat handles) keep a space
 * even if they begin or end with Han characters (matching `src/cli/words/catalogue.ts`).
 * @param {string} text
 * @returns {Ours}
 */
export function ours(text) {
  return { ours: text };
}

/**
 * @param {string | number | Ours} given
 * @returns {string}
 */
function textOf(given) {
  return typeof given === "object" && given !== null ? given.ours : String(given);
}

/**
 * Single-pass placeholder fill for English templates: braces or `$&` inside substituted values
 * are never re-interpolated.
 * @param {string} template
 * @param {Given} [values]
 * @returns {string}
 */
export function fill(template, values = {}) {
  return template.replace(/\{(\w+)\}/g, (all, name) =>
    Object.hasOwn(values, name)
      ? textOf(/** @type {string | number | Ours} */ (values[name]))
      : all,
  );
}

const HAN = /^\p{Script=Han}$/u;
const OPEN_FULLWIDTH = /^[（「]/;
const CLOSE_FULLWIDTH = /[）」]$/;

/**
 * Single-pass placeholder fill for Chinese templates (matching `src/cli/words/catalogue.ts`):
 * keeps spaces between Han text and external values, strips adjacent spaces next to `ours(...)`
 * Han fragments and full-width brackets `（` `）` `「` `」`, and never touches spaces inside values.
 * @param {string} template
 * @param {Given} [values]
 * @returns {string}
 */
export function fillChinese(template, values = {}) {
  return template.replace(/( ?)\{(\w+)\}( ?)/g, (all, before, name, after, at) => {
    if (!Object.hasOwn(values, name)) return all;
    const value = /** @type {string | number | Ours} */ (values[name]);
    const given = textOf(value);
    const own = typeof value === "object" && value !== null;
    /** @param {string | undefined} a @param {string | undefined} b */
    const joins = (a, b) => own && HAN.test(a ?? "") && HAN.test(b ?? "");
    const first = OPEN_FULLWIDTH.test(given) || joins(template[at - 1], given[0]);
    const last = CLOSE_FULLWIDTH.test(given) || joins(given.at(-1), template[at + all.length]);
    return `${first ? "" : before}${given}${last ? "" : after}`;
  });
}

/**
 * Resolves the plural-controlling number for an English `{ one, other }` entry.
 * Prefers explicit `n`, `count`, or `seats` before falling back to the first numeric value.
 * @param {Given} values
 * @returns {number | undefined}
 */
function pluralCount(values) {
  if (typeof values["n"] === "number") return values["n"];
  if (typeof values["count"] === "number") return values["count"];
  if (typeof values["seats"] === "number") return values["seats"];
  for (const v of Object.values(values)) {
    if (typeof v === "number") return v;
  }
  return undefined;
}

/**
 * Creates a typed speaker for one UI catalogue (`en` source + `zh` hash-tracked pairs).
 * @template {English} E
 * @param {E} en
 * @param {Chinese<E>} zh
 */
export function createSpeaker(en, zh) {
  /**
   * @param {keyof E & string} key
   * @param {Given} [values]
   * @param {Language} [language]
   * @returns {string}
   */
  function say(key, values = {}, language = currentLanguage) {
    if (language === "zh") {
      const pair = zh[key];
      return pair === undefined ? key : fillChinese(pair[1], values);
    }
    const entry = en[key];
    if (entry === undefined) return key;
    const template =
      typeof entry === "string" ? entry : pluralCount(values) === 1 ? entry.one : entry.other;
    return fill(template, values);
  }
  /** @param {string} key */
  say.has = (key) => Object.hasOwn(en, key);
  return say;
}

/**
 * Applies a catalogue speaker to static shell elements annotated with `data-i18n`,
 * `data-i18n-title`, `data-i18n-aria`, and `data-i18n-placeholder`.
 * @param {ParentNode | null | undefined} root
 * @param {(key: any) => string} say
 */
export function hydrateStaticDom(root, say) {
  if (root === null || root === undefined || typeof root.querySelectorAll !== "function") return;
  for (const node of root.querySelectorAll("[data-i18n]")) {
    const key = node.getAttribute("data-i18n");
    if (key) node.textContent = say(key);
  }
  for (const node of root.querySelectorAll("[data-i18n-title]")) {
    const key = node.getAttribute("data-i18n-title");
    if (!key) continue;
    const label = say(key);
    const ds = /** @type {{ dataset?: Record<string, string | undefined> }} */ (
      /** @type {unknown} */ (node)
    ).dataset;
    if (ds !== undefined && ds["uiTip"] !== undefined) {
      ds["uiTip"] = label;
    } else {
      node.setAttribute("title", label);
    }
  }
  for (const node of root.querySelectorAll("[data-i18n-aria]")) {
    const key = node.getAttribute("data-i18n-aria");
    if (key) node.setAttribute("aria-label", say(key));
  }
  for (const node of root.querySelectorAll("[data-i18n-placeholder]")) {
    const key = node.getAttribute("data-i18n-placeholder");
    if (key) node.setAttribute("placeholder", say(key));
  }
}

/** Alias for `hydrateStaticDom()`. */
export const translateDom = hydrateStaticDom;
