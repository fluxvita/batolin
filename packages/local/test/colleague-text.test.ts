import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Colleague, colleagueText, withCode } from "../src/cli/colleague-text.ts";
import { checkCodeLines } from "../src/cli/commands/device-join.ts";
import { VERSION } from "../src/version.ts";

const mick: Colleague = {
  name: "mick",
  line: "team",
  prefix: "mi-",
  at: { host: "192.168.1.20", port: 7443, address: "192.168.1.20" },
  open: { match: [{ prefix: "orch" }, "joseph-desk", "other"] },
};
const CODE = "AAAAA-BBBBB";
const LANGUAGES = ["en", "zh"] as const;

describe("the text for a colleague's agent (#1116)", () => {
  // Fails if the code is in what goes by any chat, or a value is not filled in.
  it("has everything but the code", () => {
    for (const language of LANGUAGES) {
      const text = colleagueText(mick, language);
      const all = withCode(mick, CODE, text, "2027-01-04 21:37", language);
      assert.ok(!text.includes(CODE), language);
      assert.equal(all.split(CODE).length, 2, "the code once");
      assert.ok(all.indexOf(CODE) < all.indexOf(text), "and before the text, which is whole");
      assert.ok(!/[{}]|undefined|null/.test(all), all);
      for (const said of [
        "\n   batolin device join --lan 192.168.1.20 --pair -\n",
        "batolin line show team",
        "batolin join team:mi-desk",
        "batolin start --yes --line default --json",
        "7443",
        VERSION,
        "joseph-desk",
      ])
        assert.ok(text.includes(said), `${language}: ${said}`);
      assert.ok(all.includes("batolin invite open team --to mick"));
    }
  });

  // Fails if the agent waits for a seat that nobody opened, or the owner is told to confirm nothing.
  it("nothing opened, or no seat by its name: it waits for none", () => {
    for (const open of [null, { match: [{ prefix: "orch" }] }]) {
      const text = colleagueText({ ...mick, open }, "en");
      assert.ok(!text.includes("Wait for my colleague's check"), text);
      assert.match(text, /^7\. That is all for now/m);
      const all = withCode({ ...mick, open }, CODE, text, "x", "en");
      assert.equal(all.includes("batolin invite open"), open !== null);
    }
  });

  // Fails if a hub on a port of its own, or on this computer alone, gives an address that is wrong.
  it("the port, and a hub no other computer reaches", () => {
    const at = { host: "192.168.1.20", port: 9000, address: "192.168.1.20:9000" };
    const text = colleagueText({ ...mick, at }, "en");
    assert.match(text, /port 9000 of 192\.168\.1\.20 can be reached/);
    assert.match(text, /--lan 192\.168\.1\.20:9000 --pair -/);
    const here = { host: null, port: 7443, address: null };
    assert.match(colleagueText({ ...mick, at: here }, "en"), /--lan <this hub's address> --pair -/);
  });

  // Fails if whoever joined is not told the code, or whom to read it to; or is sent back to an
  // agent that waits for a line this computer does not take part in.
  it("the end of the command: the check code, and whom to read it to", () => {
    const lines = (inviters: string[], joined: boolean) =>
      checkCodeLines("5H49M-J98KH", { inviters, joined }, "en").join("\n");
    assert.match(
      lines(["lan:joseph"], true),
      /code: 5H49M-J98KH\nRead it to joseph now.*\nYou can/s,
    );
    assert.ok(!lines(["lan:joseph"], false).includes("your agent"));
    assert.match(lines([], false), /Read it to the hub's administrator now/);
  });
});
