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

// Fails if what reads, makes, replaces or takes away a registration's file is given anything but a
// registration's directory, called `dir` or `place`: by any other name it may be the data directory,
// and with several registrations one hub's key would be used for another. The cloud link still has
// its files there: it is made for the one there is (#529, second part).
it("a registration's files are used in its directory alone", () => {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const uses =
    /\b(readDeviceKey|deviceKey|replaceDeviceKey|readConfirmKey|createConfirmKey|retireConfirmKey|changePassphrase|writeCloudFile|removeCloudFile)\(\s*([^,)]*)/g;
  const own = ["device-key.ts", "confirm-key.ts", "cloud/cloud-file.ts"];
  const other = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !own.includes(f))
    .flatMap((f) =>
      [...readFileSync(join(src, f), "utf8").matchAll(uses)]
        .filter(([, , given]) => !/^(?:\w+\.)?(?:dir|place)$/.test(given ?? ""))
        .filter(([, , given]) => !/^theRegistration\(/.test(given ?? ""))
        .map(([, fn, given]) => `${f}: ${fn}(${given})`),
    )
    .sort();
  assert.deepEqual(other, [
    "cloud/cloud-link.ts: writeCloudFile(this.o.home)",
    "cloud/cloud-link.ts: writeCloudFile(this.o.home)",
    "cloud/cloud-link.ts: writeCloudFile(this.o.home)",
  ]);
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
