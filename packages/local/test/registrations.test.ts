import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { registrations, theRegistration, usableRegistrations } from "../src/cloud/registrations.ts";
import { Sandbox } from "./helpers.ts";

// The clouds and hubs a device is registered with, asked for in one place (decision 0043).

const FILE = {
  version: 1,
  origin: "https://cloud.example.com",
  device_id: "D".repeat(43),
  device_name: "box",
};

describe("the registrations of a device", () => {
  // Fails if a device that joined nothing is given one, or one whose cloud.json is broken passes
  // for not joined (it would be joined anew over it), or is given as one that can be used.
  it("none; one; one that cannot be used", (t) => {
    const { home } = new Sandbox(t);
    assert.deepEqual(registrations(home), []);
    assert.deepEqual(theRegistration(home), { dir: home, cloud: { kind: "absent" } });
    writeFileSync(join(home, "cloud.json"), JSON.stringify(FILE), { mode: 0o600 });
    const { version: _, ...file } = FILE;
    assert.deepEqual(usableRegistrations(home), [{ dir: home, file }]);
    assert.deepEqual(theRegistration(home).cloud, { kind: "present", file });
    writeFileSync(join(home, "cloud.json"), "{ broken", { mode: 0o600 });
    assert.equal(registrations(home).length, 1);
    assert.equal(theRegistration(home).cloud.kind, "unusable");
    assert.deepEqual(usableRegistrations(home), []);
  });
});

// Fails if a rejoin's keys are looked for, or a join's made, anywhere but in the registration's own
// directory: with several, one hub would be given the key of another.
it("a registration's keys are read from its directory alone", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const by =
    /\b(?:readConfirmKey|createConfirmKey|retireConfirmKey|changePassphrase)\((?:this\.)?(?:o\.)?home\b/;
  const wrong = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && f !== "confirm-key.ts")
    .filter((f) => by.test(readFileSync(join(src, f), "utf8")));
  // The first hub start makes the first registration's (hub.ts firstStart).
  assert.deepEqual(wrong, ["cli/commands/hub.ts"]);
});

// Fails if a file reads cloud.json for itself again: it would know of one registration only, and
// not of the next. (The cloud link has the one it was made for.)
it("cloud.json is read in one place", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const reads = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .filter((f) => /\breadCloudFile\b/.test(readFileSync(join(src, f), "utf8")))
    .map((f) => relative(src, join(src, f)))
    .sort();
  assert.deepEqual(reads, ["cloud/cloud-file.ts", "cloud/cloud-link.ts", "cloud/registrations.ts"]);
});
