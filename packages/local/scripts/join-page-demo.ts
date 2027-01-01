// The page on which an invitation is answered (5.11 "一段话加入"), in every state it has, to look at and
// to style. There is no hub, no local process and no data directory: the texts are the real ones
// (cli/join-page-text.ts), and so are the page's files, read again at each load.
//
//   node packages/local/scripts/join-page-demo.ts [port]
//
// Then open the address it prints. Each state is there in English and Chinese. A button leads on as
// it would: join, and it waits; ten seconds later it is let in.

import { createServer } from "node:http";
import { type JoinPage, joinPageOf } from "../src/cli/join-page-text.ts";
import type { Language } from "../src/cli/words/catalogue.ts";
import type { JoinFailure, JoinView } from "../src/local/join-asks.ts";
import { joinAssets } from "../src/ui/join-page/assets.ts";
import { cspFor } from "../src/ui/page-host.ts";

const port = Number(process.argv[2] ?? 4178);
const MINUTE = 60_000;

const OFFERED: JoinView = {
  ...{ invite: "", shown: "demo", from: "lin", name: "mick", line: "apps", prefix: "mick-" },
  ...{ seats: ["lin-desk"], wake: true, hindrance: null, replaces: null, declined: false },
  session: { name: "work", directory: "/Users/mick/apps", asks: null },
  ...{ ask: null, carries: false },
};
type Ask = NonNullable<JoinView["ask"]>;
const ask = (o: Partial<Ask> = {}, view: Partial<JoinView> = {}): JoinView => ({
  ...OFFERED,
  ...view,
  ask: {
    ...{ state: "waiting", seat: true, checkCode: "EV2F6-9YDAX" },
    ...{ asked: Date.now() - 3 * MINUTE, until: Date.now() + 20 * 60 * MINUTE },
    ...o,
  },
});
const SEATED = {
  how: "seated" as const,
  ...{ seat: "mick-desk", session: "work", wakes: false },
};
const session = (asks: boolean) => ({ name: "work", directory: "/Users/mick/apps", asks });

const STATES: Record<string, () => { view: JoinView; failure?: JoinFailure }> = {
  offered: () => ({ view: OFFERED }),
  "offered-session-asks": () => ({ view: { ...OFFERED, session: session(true) } }),
  "offered-session-never-asks": () => ({ view: { ...OFFERED, session: session(false) } }),
  "offered-no-session": () => ({ view: { ...OFFERED, session: null } }),
  "offered-replaces-another": () => ({
    view: { ...OFFERED, replaces: { from: "ana", line: "infra" } },
  }),
  "offered-another-session": () => ({ view: { ...OFFERED, changed: true } }),
  "not-asked-no-hub": () => ({ view: OFFERED, failure: "no_hub" }),
  "not-asked-kept-off": () => ({ view: OFFERED, failure: "kept_off" }),
  "not-asked-full": () => ({ view: OFFERED, failure: "full" }),
  "not-asked-failed": () => ({ view: OFFERED, failure: "failed" }),
  waiting: () => ({ view: ask() }),
  "waiting-join-only": () => ({ view: ask({ seat: false }) }),
  "waiting-hub-away": () => ({ view: ask({ away: true }) }),
  "waiting-other-hub": () => ({ view: ask({ away: true, otherHub: true }) }),
  "waiting-code-changed": () => ({ view: ask({ before: "K7M2Q-4XRTB" }) }),
  "changed-by-owner": () => ({
    view: ask({
      state: "differs",
      now: {
        ...{ name: "mick2", line: "infra", prefix: "mick2-", devices: 2 },
        open: { match: ["lin-desk", { prefix: "ops-" }], to: "mick2-desk", wake: false },
      },
    }),
  }),
  "in-session-goes-on": () => ({ view: ask({ state: "admitted" }, { carries: true }) }),
  "in-being-told": () => ({ view: ask({ state: "admitted" }) }),
  "in-seated": () => ({
    view: ask({ state: "admitted", desk: { ...SEATED, wakes: true } }, { carries: true }),
  }),
  "in-seated-not-woken": () => ({ view: ask({ state: "admitted", desk: SEATED }) }),
  "in-session-never-asks-now": () => ({
    view: ask({ state: "admitted", desk: { how: "skips" } }),
  }),
  "in-tell-session": () => ({ view: ask({ state: "admitted", desk: { how: "not" } }) }),
  "in-join-only": () => ({ view: ask({ state: "admitted", seat: false }) }),
  declined: () => ({ view: { ...OFFERED, declined: true } }),
  ...Object.fromEntries(
    (
      [
        ...["not_them", "invite_cancelled", "another_admitted", "hub_changed", "other_hub"],
        ...["line_here", "unclear"],
      ] as NonNullable<Ask["reason"]>[]
    ).map((reason) => [
      `not-in-${reason.replaceAll("_", "-")}`,
      () => ({ view: ask({ state: "refused", reason }) }),
    ]),
  ),
  "not-in-no-reason": () => ({ view: ask({ state: "refused" }) }),
  "not-in-expired": () => ({ view: ask({ state: "expired" }) }),
  ...Object.fromEntries(
    (["other_hub", "this_hub", "not_known", "this_line", "same_line", "expired"] as const).map(
      (h) => [
        `no-way-${h.replaceAll("_", "-")}`,
        () => ({
          view: { ...OFFERED, hindrance: h, ...(h === "other_hub" ? { joined: "10.0.0.9" } : {}) },
        }),
      ],
    ),
  ),
};

/** Where each opened page got to: by state and language, from the click on. */
const clicked = new Map<string, { view: JoinView; at: number }>();

function pageOf(key: string, name: string, language: Language): JoinPage {
  const mine = clicked.get(key);
  if (mine === undefined) {
    const { view, failure } = (STATES[name] as (typeof STATES)[string])();
    return joinPageOf(view, language, { failure });
  }
  const { view, at } = mine;
  const isIn = view.ask !== null && Date.now() - at > 10_000;
  const now = isIn ? { ...view, ask: { ...view.ask, state: "admitted" } as Ask } : view;
  return joinPageOf({ ...now, carries: isIn }, language);
}

function click(key: string, name: string, body: Record<string, unknown>): void {
  if (body["op"] !== "answer" && body["op"] !== "again") return;
  const no = body["answer"] === "no" || body["yes"] === false;
  const seat = body["answer"] !== "only";
  const { view } = (STATES[name] as (typeof STATES)[string])();
  clicked.set(key, {
    view: no ? { ...view, ask: null, declined: true } : ask({ seat, asked: Date.now() }),
    at: Date.now(),
  });
}

const list = () =>
  `<!doctype html><meta charset="utf-8"><title>join page</title><h1>The page of an invitation</h1><ul>${Object.keys(
    STATES,
  )
    .map((s) => {
      const link = (l: string) => `<a href="/${l}/${s}/#token=demo-demo-demo-demo">${l}</a>`;
      return `<li>${link("en")} ${link("zh")} ${s}</li>`;
    })
    .join("")}</ul>`;

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  const send = (type: string, body: string | Buffer, status = 200) => {
    res.writeHead(status, {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Content-Security-Policy": cspFor(port),
    });
    res.end(body);
  };
  if (req.headers.host !== `127.0.0.1:${port}`) return send("text/plain", "", 421);
  if (pathname === "/") return send("text/html", list());
  const [, language, name = "", file = ""] = pathname.split("/");
  if ((language !== "en" && language !== "zh") || !Object.hasOwn(STATES, name)) {
    return send("text/plain", "no such state", 404);
  }
  const key = `${language} ${name}`;
  if (req.method === "POST") {
    let text = "";
    for await (const chunk of req) text += String(chunk);
    // Opened from the list, it begins anew.
    if (file === "session") clicked.delete(key);
    else click(key, name, JSON.parse(text) as Record<string, unknown>);
    const page = file === "session" ? {} : { page: pageOf(key, name, language) };
    return send("application/json", JSON.stringify({ ok: true, credential: "demo", ...page }));
  }
  const asset = joinAssets().get(file);
  return asset === undefined
    ? send("text/plain", "no such file", 404)
    : send(asset.type, asset.body);
});
server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`http://127.0.0.1:${port}/ (Ctrl-C to stop)\n`);
});
