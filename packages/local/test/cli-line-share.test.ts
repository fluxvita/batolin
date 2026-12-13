import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UsageError } from "../src/cli/command.ts";
import { checkShared, RULES_TEXT_MAX_BYTES } from "../src/cli/commands/line-share.ts";
import type { RequestError } from "../src/client.ts";

// `batolin line share`'s checks before anything is submitted (4.13; 5.10 "交给控制面的规则", as
// far as this device can tell): the rules file valid by 4.15 alone, at most 256 KiB, the line a
// name and not default, the hub bound by devices.

const K1 = "K".repeat(43);
const code = (c: string) => (e: unknown) => (e as RequestError).code === c;

describe("line share's checks (5.10)", () => {
  // Fails if rules the control plane takes are refused here.
  it("taken: valid rules, the hub bound", () => {
    checkShared("team", '{"version": 1}');
    checkShared(
      "team",
      JSON.stringify({
        version: 2,
        star: { hub: "orch" },
        devices: [{ device: K1, match: ["orch"] }],
      }),
    );
  });

  // Fails if one the control plane refuses gets past: not valid by 4.15 (problems given), the hub
  // not bound (or bound to another name), too long, default, not a name.
  it("refused before anything is submitted", () => {
    assert.throws(
      () => checkShared("team", '{"version": 1, "nope": 1}'),
      (e: RequestError) => e.code === "bad_request" && Array.isArray(e.details["problems"]),
    );
    assert.throws(() => checkShared("team", '{"version": 1, "version": 1}'), code("bad_request"));
    assert.throws(
      () => checkShared("team", JSON.stringify({ version: 2, star: { hub: "orch" } })),
      (e: RequestError) => e.code === "bad_request" && /\/star\/hub/.test(e.message),
    );
    assert.throws(
      () =>
        checkShared(
          "team",
          JSON.stringify({
            version: 2,
            star: { hub: "orch" },
            devices: [{ device: K1, match: ["dev"] }],
          }),
        ),
      code("bad_request"),
    );
    const long = `{"version": 1, "names": ["${"a".repeat(RULES_TEXT_MAX_BYTES)}"]}`;
    assert.throws(() => checkShared("team", long), /longer than 256 KiB/);
    assert.throws(() => checkShared("default", '{"version": 1}'), code("bad_request"));
    assert.throws(() => checkShared("no such", '{"version": 1}'), UsageError);
  });
});
