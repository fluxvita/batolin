import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The local protocol's requests (spec 4.14's table) never take a parameter named `id` or `op`:
// a request's frame is its params with the frame's own `id` and `op` over them (client.ts
// requestFrame), so such a parameter never arrives. cloud.control's was named `op` once, and
// only a real client showed it.

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SPEC = join(ROOT, "docs/zh-CN/spec/spec.md");

/** 4.14's request rows: | `name` | callers (S, U, O, A) | params | result | sections |. */
function requests(text: string): { name: string; params: string }[] {
  const rows: { name: string; params: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^\| `([a-z]+(?:\.[a-z_]+)+)` \| ([^|]+) \| ([^|]*) \|/.exec(line);
    if (m === null) continue;
    const callers = (m[2] as string).trim();
    if (!/^[SUOA](?:、[SUOA])*$/.test(callers)) continue;
    rows.push({ name: m[1] as string, params: m[3] as string });
  }
  return rows;
}

// Fails if a request in 4.14 names a parameter `id` or `op`, or the table is not found (so the
// check would pass on nothing).
test("4.14's requests: no parameter named id or op", () => {
  const rows = requests(readFileSync(SPEC, "utf8"));
  assert.ok(rows.length >= 40, `4.14's table found: ${rows.length} requests`);
  assert.ok(
    rows.some((r) => r.name === "cloud.control"),
    "cloud.control is among them",
  );
  const bad = rows.filter((r) => /`(?:id|op)`/.test(r.params)).map((r) => r.name);
  assert.deepEqual(bad, [], `parameters named id or op: ${bad.join(", ")}`);
});
