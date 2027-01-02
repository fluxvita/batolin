// Opening batolin ui (4.13): the launcher file (owner-only directory and file, the address
// inside, gone after use), and the browser registered for `http` (never the `.html` handler),
// whose command line holds the file's path and not the token. No browser is started: the
// programs are stand-ins that record their arguments.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  browserCommand,
  httpHandler,
  launcherHtml,
  type Runner,
  writeLauncher,
} from "../src/ui/open.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

const URL_ = "http://127.0.0.1:4711/AAAAAAAAAAAAAAAAAAAAAA/#token=BBBBBBBBBBBBBBBBBBBBBB";

describe("the launcher file", () => {
  // Fails if the directory is not 0700, the file not 0600, the address is not in it, or the file
  // stays after remove().
  it("0700 directory, 0600 file with the address, removed once", (t) => {
    const sb = new Sandbox(t);
    const l = writeLauncher(sb.home, URL_);
    assert.equal(statSync(join(sb.home, "ui")).mode & 0o777, 0o700);
    assert.equal(statSync(l.path).mode & 0o777, 0o600);
    const html = readFileSync(l.path, "utf8");
    assert.ok(html.includes(`location.replace(${JSON.stringify(URL_)})`));
    assert.ok(html.includes(`content="0;url=${URL_}"`), "the meta refresh fallback");
    l.remove();
    l.remove();
    assert.equal(existsSync(l.path), false);
  });

  // Fails if a ui directory others can use, or a link in its place, is written into.
  it("refused: a directory open to others, or a link", (t) => {
    const sb = new Sandbox(t);
    mkdirSync(join(sb.home, "ui"), { mode: 0o700 });
    chmodSync(join(sb.home, "ui"), 0o755);
    assert.throws(() => writeLauncher(sb.home, URL_), /group or other/);
    const other = new Sandbox(t);
    const sb2 = new Sandbox(t);
    symlinkSync(other.home, join(sb2.home, "ui"));
    assert.throws(() => writeLauncher(sb2.home, URL_), /not a directory/);
  });

  // Fails if something that is not a batolin ui address could be written into the page (a
  // quote or a tag would break out of the script or the attribute), or a page on localhost, which a
  // passkey needs, is not opened.
  it("only a batolin ui address", () => {
    const named = URL_.replace("127.0.0.1", "localhost");
    assert.ok(launcherHtml(named).includes(`location.replace(${JSON.stringify(named)})`));
    for (const bad of [
      named.replace("localhost", "localhost.evil.example"),
      named.replace("localhost", "user@localhost"),
      `${URL_}"`,
      `${URL_}</script>`,
      "javascript:alert(1)",
      "http://evil.example/x/#token=a",
    ]) {
      assert.throws(() => launcherHtml(bad), /not a batolin ui address/, bad);
    }
  });
});

describe("the http browser", () => {
  const PLIST = JSON.stringify({
    LSHandlers: [
      { LSHandlerContentType: "public.html", LSHandlerRoleAll: "com.example.editor" },
      { LSHandlerURLScheme: "mailto", LSHandlerRoleAll: "com.example.mail" },
      { LSHandlerURLScheme: "http", LSHandlerRoleAll: "com.example.browser" },
    ],
  });

  /** A runner answering `answers[cmd]`, recording every call. */
  function runner(answers: Record<string, { code: number; stdout: string }>) {
    const calls: [string, readonly string[]][] = [];
    const run: Runner = async (cmd, args) => {
      calls.push([cmd, args]);
      return answers[cmd] ?? { code: 1, stdout: "" };
    };
    return { run, calls };
  }

  // Fails if the .html handler (often an editor) or another scheme's is taken for http.
  it("macOS: LaunchServices' http handler, opened with open -b", async () => {
    assert.equal(httpHandler(PLIST), "com.example.browser");
    const r = runner({ plutil: { code: 0, stdout: PLIST } });
    const c = await browserCommand("/data/ui/open-1.html", {
      platform: "darwin",
      run: r.run,
      home: "/Users/someone",
    });
    assert.deepEqual(c, {
      cmd: "open",
      args: ["-b", "com.example.browser", "/data/ui/open-1.html"],
    });
    assert.ok(!JSON.stringify(c).includes("token"), "only the file's path");
  });

  // Fails if, with no http handler recorded (a new Mac), anything is opened (open <file> would
  // take the .html handler).
  it("macOS without an http handler: nothing", async () => {
    for (const stdout of [
      JSON.stringify({
        LSHandlers: [{ LSHandlerContentType: "public.html", LSHandlerRoleAll: "x" }],
      }),
      "{}",
      "not json",
      JSON.stringify({ LSHandlers: [{ LSHandlerURLScheme: "http", LSHandlerRoleAll: "-a; rm" }] }),
    ]) {
      const r = runner({ plutil: { code: 0, stdout } });
      assert.equal(
        await browserCommand("/f.html", { platform: "darwin", run: r.run }),
        null,
        stdout,
      );
    }
    const missing = runner({});
    assert.equal(await browserCommand("/f.html", { platform: "darwin", run: missing.run }), null);
  });

  // Fails if Linux does not take xdg-settings' browser, or takes a value that is not a desktop
  // file's name.
  it("Linux: xdg-settings and gtk-launch; another platform: nothing", async () => {
    const ok = runner({ "xdg-settings": { code: 0, stdout: "firefox.desktop\n" } });
    assert.deepEqual(await browserCommand("/f.html", { platform: "linux", run: ok.run }), {
      cmd: "gtk-launch",
      args: ["firefox.desktop", "/f.html"],
    });
    const odd = runner({ "xdg-settings": { code: 0, stdout: "--help\n" } });
    assert.equal(await browserCommand("/f.html", { platform: "linux", run: odd.run }), null);
    const win = runner({});
    assert.equal(await browserCommand("/f.html", { platform: "win32", run: win.run }), null);
    assert.equal(win.calls.length, 0);
  });
});
