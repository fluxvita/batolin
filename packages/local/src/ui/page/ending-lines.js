// The lines removed on another of the person's computers that this one clears, too, said at the top
// of the page (specification 5.0 "line 被删除", 4.13, #731), and another person's lines the person
// is no longer on (5.0 "不再是协作者", #996), whatever line is shown. From local.status
// `ending_lines` and `left_lines`, pushed by local.follow.
//
// Kept and cleared on the command line only: the page gives the command and does not run it.

import { getLanguage, ours } from "./i18n.js";
import { quoted, textElement } from "./text.js";
import { t as say } from "./words-chrome.js";

/** A line's name on the wire (4.3): what is not one is never put in a command. */
const NAME = /^[a-z0-9_-]{1,64}$/;
/** One that goes within this long of being learnt of is a command's own, about to do it (5.0). */
const COMMANDS_OWN_MS = 60_000;
/** How long after its time such a one is taken as being cleared still, not as stuck. */
const LATE_MS = 5 * 60_000;
/** The notes shown whole; the rest are folded into one line, or they would crowd out the page. */
const SHOWN = 2;

/**
 * @typedef {{
 *   line: string, text: string, commands: { does: string, command: string }[], warns: boolean,
 *   left?: boolean,
 * }} EndingNote
 */

/** A day as the person's calendar has it, with the time: 2026-12-31 15:04. @param {number} ms */
function dayAndTime(ms) {
  const d = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * What to say of local.status's `ending_lines`, the soonest first; what is not of the shape is
 * left out.
 * @param {unknown} raw
 * @param {number} now
 * @returns {EndingNote[]}
 */
export function endingNotes(raw, now) {
  if (!Array.isArray(raw)) return [];
  /** @type {{ at: number, note: EndingNote }[]} */
  const out = [];
  for (const item of raw) {
    const e = /** @type {Record<string, unknown> | null} */ (item);
    if (e === null || typeof e !== "object") continue;
    const line = e["line"];
    const at = e["clears_at"];
    if (typeof line !== "string" || !NAME.test(line)) continue;
    const keep = `batolin line keep ${line}`;
    const remove = `batolin line remove ${line}`;
    if (at === null) {
      // A collaborator's computer: nothing here goes by itself.
      out.push({
        at: Number.POSITIVE_INFINITY,
        note: {
          line,
          text: say("ending.removedByOwner", { line: quoted(line) }),
          commands: [
            { does: say("ending.keepStopShowing"), command: keep },
            { does: say("ending.clearIt"), command: remove },
          ],
          warns: false,
        },
      });
      continue;
    }
    if (typeof at !== "number" || !Number.isFinite(new Date(at).getTime())) continue;
    const learned = e["learned_at"];
    if (typeof learned === "number" && at - learned <= COMMANDS_OWN_MS && now < at + LATE_MS) {
      continue;
    }
    const by = e["by"];
    const where =
      typeof by === "string" && by !== ""
        ? say("ending.onYourComputer", { device: quoted(by) })
        : say("ending.onAnotherComputer");
    const when =
      at <= now ? say("ending.aboutToClear") : say("ending.clearedOn", { time: dayAndTime(at) });
    out.push({
      at,
      note: {
        line,
        text: say("ending.removedWhere", {
          line: quoted(line),
          where: ours(where),
          when: ours(when),
        }),
        commands: [{ does: say("ending.keepLocalOnly"), command: keep }],
        warns: true,
      },
    });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map((x) => x.note);
}

/**
 * Whether local.status's `cloud` says the hub takes this computer no more (`state: "revoked"`,
 * 4.13, #987): none of `left_lines` is listed beside that.
 * @param {unknown} cloud
 */
function cloudRevoked(cloud) {
  return (
    cloud !== null &&
    typeof cloud === "object" &&
    /** @type {Record<string, unknown>} */ (cloud)["state"] === "revoked"
  );
}

/**
 * What to say of local.status's `left_lines` (another person's lines this user is no longer on,
 * 5.0, 4.13, #996), the latest first; none when `cloud.state` is `"revoked"`, and what is not of
 * the shape is left out.
 * @param {unknown} raw
 * @param {unknown} [cloud]
 * @returns {EndingNote[]}
 */
export function leftNotes(raw, cloud) {
  if (cloudRevoked(cloud) || !Array.isArray(raw)) return [];
  /** @type {{ at: number, note: EndingNote }[]} */
  const out = [];
  for (const item of raw) {
    const l = /** @type {Record<string, unknown> | null} */ (item);
    if (l === null || typeof l !== "object") continue;
    const line = l["line"];
    const owner = l["owner"];
    const at = l["at"];
    if (typeof line !== "string" || !NAME.test(line)) continue;
    if (typeof owner !== "string" || owner === "") continue;
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    const ms = at * 1000;
    if (!Number.isFinite(new Date(ms).getTime())) continue;
    const keep = `batolin line keep ${line}`;
    const remove = `batolin line remove ${line}`;
    out.push({
      at: ms,
      note: {
        line,
        text: say("ending.leftLine", {
          line: quoted(line),
          owner: quoted(owner),
          time: dayAndTime(ms),
        }),
        commands: [
          { does: say("ending.keepStopShowing"), command: keep },
          { does: say("ending.clearIt"), command: remove },
        ],
        warns: false,
        left: true,
      },
    });
  }
  return out
    .sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : a.note.line.localeCompare(b.note.line)))
    .map((x) => x.note);
}

/**
 * The line the notes past SHOWN are folded into; some of them may be lines that stay, or lines
 * the person is no longer on (which are never called removed).
 * @param {EndingNote[]} rest
 */
export function foldedText(rest) {
  const n = rest.length;
  const left = rest.filter((note) => note.left === true).length;
  if (left === 0) {
    if (!rest.every((note) => note.warns)) {
      return say("ending.foldRemoved", { count: n });
    }
    return say("ending.foldClearing", { count: n });
  }
  if (left === n) {
    return say("ending.foldLeft", { count: n });
  }
  const ending = rest.filter((note) => note.left !== true);
  const m = ending.length;
  const endingPart = ending.every((note) => note.warns)
    ? say("ending.foldClearingPart", { count: m })
    : say("ending.foldRemoved", { count: m });
  return say("ending.foldMixed", { ending: ours(endingPart), left });
}

/**
 * Shows the notes in `box`; drawn again only when they changed.
 * @param {HTMLElement} box
 * @param {unknown} raw local.status's `ending_lines`
 * @param {{ left?: unknown, cloud?: unknown, now: number, copyText: (text: string, btn: HTMLElement) => void }} o
 */
export function renderEndingLines(box, raw, o) {
  const notes = [...endingNotes(raw, o.now), ...leftNotes(o.left, o.cloud)];
  const lang = getLanguage();
  const said = JSON.stringify([lang, notes]);
  if (box.dataset["said"] === said) return;
  box.dataset["said"] = said;
  box.hidden = notes.length === 0;
  const colon = lang === "zh" ? "：" : ": ";
  /** @type {HTMLElement[]} */
  const rows = notes.map((note) => {
    const row = document.createElement("div");
    row.className = note.warns ? "top-note is-warn" : "top-note";
    row.append(textElement(document, "p", note.text));
    for (const { does, command } of note.commands) {
      const p = document.createElement("p");
      const copy = /** @type {HTMLButtonElement} */ (
        textElement(document, "button", say("ending.copy"))
      );
      copy.type = "button";
      copy.className = "btn-subtle sm";
      copy.title = say("ending.copyCmd", { command });
      copy.addEventListener("click", () => o.copyText(command, copy));
      p.append(
        textElement(document, "span", `${does}${colon}`),
        textElement(document, "code", command),
      );
      p.append(copy);
      row.append(p);
    }
    return row;
  });
  if (rows.length > SHOWN) {
    const rest = notes.slice(SHOWN);
    const fold = document.createElement("details");
    fold.className = rest.some((note) => note.warns) ? "top-note is-warn" : "top-note";
    fold.append(textElement(document, "summary", foldedText(rest)), ...rows.splice(SHOWN));
    rows.push(fold);
  }
  box.replaceChildren(...rows);
}
