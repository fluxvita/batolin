// What `batolin confirm` shows of a proposal before the passphrase is asked (5.11 "人在场": as
// 5.10's confirmation page has it): its kind, who proposed it and when, and its key points, with a
// line.rules proposal's changes listed as the page lists them (the ones that may raise privileges
// first). Text the initiator gave (device names, line names, rules) is data: control characters
// shown as "?", so it cannot move the cursor or pass for the command's own lines. Pure: lines
// of text, no terminal.

import { rulesChanges } from "../hub/proposals/rules-diff.ts";
import { visible } from "./picker.ts";

/** A content's time (5.10: `created`, `exp` are Unix seconds), as RFC 3339. */
const time = (s: unknown) =>
  typeof s === "number" && Number.isFinite(s) ? new Date(s * 1000).toISOString() : "?";
const text = (v: unknown) => visible(typeof v === "string" ? v : (JSON.stringify(v) ?? "?"));
/** A value as one line of JSON, controls made visible. */
const json = (v: unknown) => visible(JSON.stringify(v) ?? "undefined");

/** The lines shown for `content` (a proposal object, 5.10), as the hub gave it. */
export function confirmPage(content: Record<string, unknown>): string[] {
  const kind = text(content["kind"]);
  const initiator = (content["initiator"] ?? {}) as Record<string, unknown>;
  const params = (content["params"] ?? {}) as Record<string, unknown>;
  const by =
    initiator["device_name"] == null
      ? text(initiator["user"])
      : `${text(initiator["user"])} on device "${text(initiator["device_name"])}"`;
  const lines = [
    `Proposal ${text(content["proposal_id"])}: ${kind}`,
    `  proposed by ${by} at ${time(content["created"])}, expires ${time(content["exp"])}`,
  ];
  switch (content["kind"]) {
    case "device.approve":
      lines.push(
        `  approve device "${text(params["device_name"])}" into your account`,
        `  check code: ${text(params["check_code"])} (refuse if the device is not at hand)`,
      );
      break;
    case "device.revoke":
      lines.push(`  revoke device "${text(params["device_name"])}" (${text(params["device"])})`);
      break;
    case "line.create":
      lines.push(`  create line "${text(params["name"])}", with these rules:`);
      for (const l of String(params["rules"] ?? "").split("\n")) lines.push(`    ${visible(l)}`);
      break;
    case "line.rules":
      lines.push(...rulesLines(params));
      break;
    default:
      for (const [k, v] of Object.entries(params)) lines.push(`  ${visible(k)}: ${json(v)}`);
  }
  return lines;
}

function rulesLines(params: Record<string, unknown>): string[] {
  const lines = [`  change the rules of line "${text(params["line"])}"`];
  let changes: ReturnType<typeof rulesChanges>;
  try {
    changes = rulesChanges(String(params["previous"]), String(params["rules"]));
  } catch {
    return [...lines, "  (the rules cannot be compared: see the full texts)", ...fullTexts(params)];
  }
  const show = (c: ReturnType<typeof rulesChanges>["raising"][number]) => {
    const about = c.device === undefined ? visible(c.key) : `${visible(c.key)} ${text(c.device)}`;
    return `    ${about}: ${visible(c.what)}: ${json(c.before)} -> ${json(c.after)}`;
  };
  lines.push(
    changes.raising.length === 0
      ? "  nothing that may give more than before"
      : "  may give more than before:",
    ...changes.raising.map(show),
  );
  if (changes.other.length > 0) lines.push("  other changes:", ...changes.other.map(show));
  const released = (params["names_released"] ?? []) as Record<string, unknown>[];
  if (released.length > 0) {
    lines.push(
      "  names released:",
      ...released.map((n) => `    ${text(n["name"])} (${text(n["kind"])})`),
    );
  }
  return [...lines, ...fullTexts(params)];
}

function fullTexts(params: Record<string, unknown>): string[] {
  const block = (title: string, t: unknown) => [
    `  ${title}:`,
    ...String(t ?? "")
      .split("\n")
      .map((l) => `    ${visible(l)}`),
  ];
  return [...block("new rules", params["rules"]), ...block("rules now", params["previous"])];
}
