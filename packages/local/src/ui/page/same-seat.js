// Whether a seat's name is still the one's a draft was written to (specification 4.13): the name
// may be another computer's seat's from one moment to the next, or a new session's after the seat
// was gone. What was written is never sent to another without the person being told.

import { t as say } from "./words-seat.js";

/** Beside a draft: the name is certainly another's now. */
export const OTHER_SESSION_DRAFT =
  "A new session has this name now: read what you wrote before you send it.";
/** The same where it cannot be told. */
export const PERHAPS_OTHER_DRAFT =
  "A seat has this name again, perhaps another session: read what you wrote before you send it.";

/**
 * Watches one seat from the first time it is seen. What it finds stays: the draft is the same.
 */
export function watchSeat() {
  /** @type {{ device: string, session: string | null } | null} */
  let was = null;
  let gone = false;
  /** @type {"" | "other" | "perhaps"} */
  let noteKind = "";
  let times = 0;
  /** @param {"other" | "perhaps"} kind */
  const went = (kind) => {
    noteKind = kind;
    times++;
  };
  return {
    /**
     * @param {Record<string, unknown> | undefined} o its state object now (undefined: no seat has
     * the name) @param {string | null | undefined} localDevice
     */
    see(o, localDevice) {
      if (o === undefined) {
        gone = was !== null;
        return;
      }
      const at = typeof o["device_name"] === "string" ? o["device_name"] : "";
      const session = typeof o["session_id"] === "string" ? o["session_id"] : null;
      if (was === null) {
        was = { device: at === localDevice ? "" : at, session };
        return;
      }
      // One of another computer that the hub cannot say now: where it was.
      const unsaid = at === "" && "remote_reason" in o;
      const device = unsaid ? was.device : at === localDevice ? "" : at;
      if (device !== was.device) went("other");
      else if (gone && (session === null || was.session === null)) {
        went(noteKind === "" ? "perhaps" : noteKind);
      } else if (gone && session !== was.session) went("other");
      gone = false;
      was = { device, session };
    },
    /** What to say beside the draft ("": it is the same seat). */
    note: () =>
      noteKind === "other"
        ? say("sameSeat.otherSessionDraft")
        : noteKind === "perhaps"
          ? say("sameSeat.perhapsOtherDraft")
          : "",
    /** How often the name went to another: told of one, the person is told of the next as well. */
    times: () => times,
  };
}
