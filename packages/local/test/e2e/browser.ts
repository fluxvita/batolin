import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { authenticator } from "../authenticator.ts";
import type { Device, Devices } from "./devices.ts";

// The browser of a device of devices.ts, for the pages that are good for one request (0063, 0067):
// what would be opened in it, and the page's requests as its script makes them.

/** What the browser would open: `open` and `plutil` of this device's own, which keep the file. */
export function browser(d: Device): () => string | null {
  const bin = join(d.userHome, "bin");
  const kept = join(d.userHome, "opened.html");
  mkdirSync(bin, { recursive: true });
  const program = (name: string, text: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const handler = { LSHandlers: [{ LSHandlerURLScheme: "http", LSHandlerRoleAll: "a.browser" }] };
  program("plutil", `echo '${JSON.stringify(handler)}'`);
  program("open", `cp "$3" "${kept}"`);
  program("xdg-settings", "echo a-browser.desktop");
  program("gtk-launch", `cp "$2" "${kept}"`);
  return () =>
    existsSync(kept) ? (/url=(http[^"]+)"/.exec(readFileSync(kept, "utf8"))?.[1] ?? null) : null;
}

interface Asked<P> {
  ok: boolean;
  page: P;
  touch?: { challenge: string; id: string | null };
  error?: { code: string; reason?: string };
}

/** The page, as it runs in the browser: what it shows goes back with each answer. */
export async function page<
  P extends {
    shown: string;
    buttons: { label: string; answer?: unknown }[];
    items?: { item: string; ticked: boolean }[];
  },
>(all: Devices, opened: () => string | null) {
  const url = new URL(await all.wait("a page opened", async () => opened()));
  const base = `${url.origin}${url.pathname}`;
  const post = async (name: string, value: object, headers: Record<string, string> = {}) =>
    (await (
      await fetch(`${base}${name}`, {
        ...{ method: "POST", body: JSON.stringify(value) },
        headers: { origin: url.origin, ...headers },
      })
    ).json()) as Record<string, unknown>;
  const { credential } = await post("session", { token: url.hash.slice("#token=".length) });
  const ask = async (value: object) =>
    (await post("api", value, { authorization: `Bearer ${credential}` })) as unknown as Asked<P>;
  return {
    look: async () => (await ask({ op: "look" })).page,
    /** `touched`: the permission ticked as well, and given with this one (0067). */
    choose: async (label: RegExp, touched?: ReturnType<typeof authenticator>) => {
      const { page: now } = await ask({ op: "look" });
      const button = now.buttons.find((b) => label.test(b.label));
      assert.ok(button !== undefined, JSON.stringify(now));
      const { label: _, ...answer } = button;
      const { shown, items } = now;
      if (items === undefined) return ask({ op: "answer", ...answer, shown });
      const on = items.filter((i) => i.ticked || (i.item === "allow" && touched !== undefined));
      const given = { ticked: button.answer === true ? on.map((i) => i.item) : [], shown };
      if (touched === undefined) return ask({ op: "answer", ...given });
      const { touch } = await ask({ op: "touch", ...given });
      assert.ok(touch !== undefined, "a touch is asked for");
      const passkey = touched.make(touch.challenge, url.origin);
      return ask({ op: "answer", ...given, passkey });
    },
  };
}
