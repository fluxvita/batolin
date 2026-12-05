// The web pages' basics (5.10 "人那一侧"): cookies as 5.10 asks, the Origin check, the headers
// every page carries, and text from someone else shown as data.

import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import {
  cookieOf,
  escapeHtml,
  LOGIN_COOKIE,
  localPath,
  SESSION_COOKIE,
  sameOrigin,
  securityHeaders,
  setCookie,
  shown,
  stripUnsafe,
} from "../src/web/http.ts";

const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

// Fails if the session cookie lacks any attribute 5.10 asks for, or a cookie without the
// __Host- prefix (or with a value needing escaping) can be set.
test("cookies: __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain", () => {
  const c = setCookie(SESSION_COOKIE, "abc_DEF-123", { maxAge: 12 * 3600 });
  assert.equal(
    c,
    "__Host-batolin-session=abc_DEF-123; Path=/; Max-Age=43200; Secure; HttpOnly; SameSite=Lax",
  );
  assert.doesNotMatch(c, /Domain/i);
  assert.match(
    setCookie(LOGIN_COOKIE, "", { maxAge: 0 }),
    /^__Host-batolin-login=; Path=\/; Max-Age=0;/,
  );
  assert.throws(() => setCookie("batolin-session", "x", { maxAge: 1 }), /__Host-/);
  assert.throws(() => setCookie(SESSION_COOKIE, "a;b", { maxAge: 1 }), /base64url/);
});

// Fails if a cookie sent twice is taken (which one would be a guess), or a value that is not
// base64url is taken.
test("reading a cookie: once, base64url", () => {
  assert.equal(
    cookieOf(req({ cookie: `a=1; ${SESSION_COOKIE}=tok_1; b=2` }), SESSION_COOKIE),
    "tok_1",
  );
  assert.equal(cookieOf(req({}), SESSION_COOKIE), null);
  assert.equal(
    cookieOf(req({ cookie: `${SESSION_COOKIE}=a; ${SESSION_COOKIE}=b` }), SESSION_COOKIE),
    null,
  );
  assert.equal(cookieOf(req({ cookie: `${SESSION_COOKIE}=a%20b` }), SESSION_COOKIE), null);
  assert.equal(cookieOf(req({ cookie: `${SESSION_COOKIE}=` }), SESSION_COOKIE), null);
  assert.equal(cookieOf(req({ cookie: `x${SESSION_COOKIE}=a` }), SESSION_COOKIE), null);
});

// Fails if a state-changing request from another origin, or with no Origin at all, is taken.
test("Origin: exactly the cloud's own", () => {
  const origin = "https://batolin.example.com";
  assert.ok(sameOrigin(req({ origin }), origin));
  for (const o of [
    "https://evil.example",
    "https://batolin.example.com:444",
    "null",
    "http://batolin.example.com",
  ]) {
    assert.ok(!sameOrigin(req({ origin: o }), origin), o);
  }
  assert.ok(!sameOrigin(req({}), origin), "no Origin: refused");
});

test("every page: not cached, scripts only from this origin's files, never framed, no referrer", () => {
  const h = securityHeaders();
  assert.equal(h["cache-control"], "no-store");
  assert.match(h["content-security-policy"] ?? "", /default-src 'none'/);
  assert.match(h["content-security-policy"] ?? "", /frame-ancestors 'none'/);
  assert.match(h["content-security-policy"] ?? "", /form-action 'self'/);
  // WebAuthn needs the browser's API: scripts from this origin's files only, never inline.
  assert.match(h["content-security-policy"] ?? "", /script-src 'self';/);
  assert.match(h["content-security-policy"] ?? "", /connect-src 'self';/);
  assert.doesNotMatch(h["content-security-policy"] ?? "", /unsafe-inline|unsafe-eval|data:|\*/);

  assert.equal(h["referrer-policy"], "no-referrer");
  assert.equal(h["x-frame-options"], "DENY");
});

// Fails if text from someone else keeps control or direction-changing characters (5.10), or is
// not escaped.
test("text from someone else is shown as data", () => {
  assert.equal(stripUnsafe("dev‮exe.txt"), "devexe.txt");
  assert.equal(stripUnsafe("a\u0000b\u0007c\u001bd\u007fe\u0085f"), "abcdef");
  assert.equal(stripUnsafe("⁦x⁩‎‏؜"), "x");
  assert.equal(stripUnsafe("日本語 émoji 🙂"), "日本語 émoji 🙂");
  const zw = [0x200b, 0x2060, 0xfeff, 0x200d].map((c) => String.fromCodePoint(c));
  assert.equal(stripUnsafe(`a${zw.join("b")}c`), "abbbc", "zero-width characters");
  assert.equal(
    escapeHtml(`<b a="1">'&'</b>`),
    "&lt;b a=&quot;1&quot;&gt;&#39;&amp;&#39;&lt;/b&gt;",
  );
  assert.equal(shown("<i>‮dev</i>"), "&lt;i&gt;dev&lt;/i&gt;");
});

// Fails if where to go after a login can be another host (an open redirect).
test("after a login: a path on this origin only", () => {
  assert.equal(localPath("/devices?x=1"), "/devices?x=1");
  for (const bad of [
    null,
    "",
    "devices",
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "/a\u0000b",
    "/a\\b",
    "/中",
    "/a b",
    `/x${String.fromCodePoint(0x7f)}`,
  ]) {
    assert.equal(localPath(bad), "/", String(bad));
  }
});
