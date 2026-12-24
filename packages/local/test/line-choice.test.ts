import assert from "node:assert/strict";
import { test } from "node:test";
import { onLine, unknownSession } from "../src/cli/text.ts";

const client = (line: string, from: string | null, lines: string[] | null) => ({
  caller: { kind: "unclaimed" as const, line },
  lineChoice: { from, lines },
});

// Fails if, the session not known, an empty default line is shown without saying that it is only
// the default, where the seats are, and what does know; or any of it is said otherwise.
test("what is said of the line, above what is on it", () => {
  const said = onLine(client("default", "default", ["default", "team"]), "no seats");
  assert.match(
    said,
    /^line default\nbatolin cannot tell which session .* looks at line default\.\n/,
  );
  assert.match(said, /Lines with seats on this device: team\. .*batolin status <line>/);
  assert.match(said, /the batolin tool knows which seat its session is.*\nno seats$/);
  const none = onLine(client("default", "default", []), "no seats");
  assert.match(none, /No other line on this device has a seat\./);
  assert.match(
    onLine(client("team", "process", null), "x"),
    /^line team \(that of the seats in the host process this runs in: .*\)\nx$/,
  );
  for (const from of ["given", "current", "default", null]) {
    assert.equal(onLine(client("default", from, null), "x"), "line default\nx", String(from));
    assert.equal(unknownSession(client("default", from, null)), null);
  }
  assert.equal(onLine({ caller: { kind: "operator", line: "a" } }, "x"), "line a\nx");
});
