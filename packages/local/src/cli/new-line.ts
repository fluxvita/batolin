// A seat on a line that is not on this device (4.13 "加入"): said with the lines there are, the
// likeliest first, and made only when that is asked for.

import { RequestError } from "../client.ts";

/** `err` as the refusal of a line that is not here, `command` with --new-line in it; else as is. */
export function noSuchLine(err: unknown, line: string, command: string): unknown {
  if (!(err instanceof RequestError) || err.code !== "unknown_name") return err;
  const { lines } = err.details;
  if (!Array.isArray(lines)) return err;
  const names = lines.filter((l): l is string => typeof l === "string");
  return new RequestError({
    ...err.details,
    code: err.code,
    message: `there is no line ${line} on this computer${
      names.length === 0 ? "" : ` (its lines: ${names.join(", ")})`
    }; to make it a new line: ${command} --new-line`,
  });
}
