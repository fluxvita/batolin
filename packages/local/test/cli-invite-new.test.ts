// `batolin invite new`, `invite cancel` and what `invite ls` says of them (4.13, 5.11 "一段话加入"). The
// local process is a stand-in (invite-new.test.ts has the real one). Each test says what makes it
// fail.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { it } from "node:test";
import { type CommandContext, EXIT, UsageError } from "../src/cli/command.ts";
import {
  admissionLines,
  type InviteNewDeps,
  inviteNewCommand,
  inviteText,
} from "../src/cli/commands/invite-new.ts";
import { type Client, RequestError } from "../src/client.ts";
import { type Invitation, readInvite } from "../src/protocol/admission.ts";
import { VERSION } from "../src/version.ts";

const INVITATION: Invitation = {
  id: Buffer.alloc(16, 1).toString("base64url"),
  origin: "https://192.168.1.5:7443",
  fingerprint: Buffer.alloc(32, 3).toString("base64url"),
  ...{ from: "lin", name: "mick", line: "apps", prefix: "mick-" },
  open: { match: ["lin-desk"], to: "mick-desk", wake: true },
  expires: 1_900_000_000_000,
};

async function run(
  o: InviteNewDeps & {
    kind?: string;
    line?: string;
    values?: Record<string, unknown>;
    joined?: boolean;
    refuse?: (params: Record<string, unknown>) => RequestError | null;
  } = {},
) {
  const asked: Record<string, unknown>[] = [];
  let out = "";
  const client = {
    caller: { kind: o.kind ?? "operator" },
    request: async (op: string, params: Record<string, unknown>) => {
      if (op === "local.status") {
        const lines = o.joined === false ? [] : ["apps"];
        return { cloud: { state: "connected", device_id: "d", lines } };
      }
      if (op === "status.get") {
        return ["lin-main", "mick-x"].map((seat) => ({ line: "apps", seat, instance: null }));
      }
      if (op === "collaborator.list") return { collaborators: [] };
      assert.equal(op, "invite.new");
      asked.push(params);
      const no = o.refuse?.(params) ?? null;
      if (no !== null) throw no;
      return INVITATION;
    },
  } as unknown as Client;
  const ctx = {
    ...{ env: {}, json: false, signal: new AbortController().signal, line: o.line ?? "apps" },
    ...{ stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() },
    language: async () => "en",
    connect: async () => client,
    emit: (_: unknown, text: () => string) => {
      out += text();
    },
  } as unknown as CommandContext;
  const command = inviteNewCommand(o);
  const given = { values: o.values ?? {}, positionals: ["mick"] };
  const code = await command.run(ctx, given as unknown as Parameters<typeof command.run>[1]);
  return { code, out, asked };
}

// Fails if the text has another command for joining, an invitation that cannot be read, or asks the
// agent to click or for a passphrase.
it("the text: the one command, and what not to do", () => {
  for (const language of ["en", "zh"] as const) {
    const text = inviteText(INVITATION, language);
    const commands = text.match(/batolin device join .*/g) ?? [];
    assert.equal(commands.length, 1, language);
    const invite = /--invite (\S+)$/.exec(commands[0] as string)?.[1] as string;
    assert.deepEqual(readInvite(invite), INVITATION);
    assert.ok(text.includes(VERSION));
    assert.match(text, language === "en" ? /do not click on that page for me/ : /不要替我点那一页/);
    assert.doesNotMatch(text, /[{}]/);
  }
});

// Fails if the default is not left to the hub, or what the owner says is lost on the way.
it("the owner: the hub's default, or as they say", async () => {
  const plain = await run();
  assert.deepEqual(plain.asked, [{ name: "mick", line: "apps" }]);
  assert.match(plain.out, /no secret in it[\s\S]*batolin invite admit mick/);
  const more = await run({ values: { prefix: "m-", open: ["lin-main", "lin-*"] } });
  assert.deepEqual(more.asked[0]?.["open"], {
    ...{ match: ["lin-main", { prefix: "lin-" }], to: "m-desk", wake: true },
  });
});

// Fails if a session's command shares a line, or leaves out what it was given that a seat may not
// say (the local process refuses it, and it should be seen).
it("a session: passed on as given, nothing asked of anybody", async () => {
  const never = async () => assert.fail("asked");
  const r = await run({
    ...{ kind: "seat", joined: false, yes: never, share: never, pick: never },
    values: { prefix: "m-" },
  });
  assert.deepEqual(r.asked, [{ name: "mick", line: "apps", prefix: "m-" }]);
  await assert.rejects(run({ kind: "unclaimed" }), { code: "not_allowed" });
});

// Fails if a line of their own is shared without a yes, or an invitation asked for after a no.
it("a line not on the hub: a yes first, then shared, then asked for", async () => {
  const shared: string[] = [];
  const share = async (_: CommandContext, line: string) => {
    shared.push(line);
    return EXIT.ok;
  };
  const no = await run({ joined: false, yes: async () => false, share });
  assert.deepEqual([no.code, no.asked, shared], [EXIT.error, [], []]);
  const yes = await run({ joined: false, yes: async () => true, share });
  assert.deepEqual([yes.code, yes.asked.length, shared], [EXIT.ok, 1, ["apps"]]);
  const failed = await run({ joined: false, yes: async () => true, share: async () => EXIT.error });
  assert.deepEqual([failed.code, failed.asked], [EXIT.error, []]);
  // Nobody there to say yes.
  await assert.rejects(run({ joined: false, share }), { code: "not_joined" });
});

// Fails if somebody else's seat is offered, or one is chosen for the person.
it("no seat called -desk: which one, asked", async () => {
  const refuse = (p: Record<string, unknown>) =>
    p["open"] === undefined
      ? new RequestError({ code: "bad_request", message: "none", why: "no_desk" })
      : null;
  let offered: string[] = [];
  const r = await run({
    refuse,
    pick: async (_q, seats) => {
      offered = seats;
      return 0;
    },
  });
  assert.deepEqual(offered, ["lin-main"]);
  assert.deepEqual(r.asked[1]?.["open"], { match: ["lin-main"], to: "mick-desk", wake: true });
  await assert.rejects(run({ refuse, pick: async () => null }), /Which one/);
});

// Fails if a refusal leaves the owner without the way on.
it("refused: why, and what to do", async () => {
  for (const [error, said] of [
    [{ code: "name_taken", why: "name_used" }, /choose another name/],
    [{ code: "name_taken" }, /^RequestError: x$|^Error: x$/],
    [{ code: "name_taken", why: "has_account" }, /batolin invite create apps --to mick/],
    [{ code: "not_allowed", reason: "loopback" }, /hub start --listen/],
    [{ code: "not_allowed", why: "address" }, /not one of a local network/],
    [
      { code: "not_allowed", why: "invited" },
      /^RequestError: mick has an invitation from your user already/,
    ],
    [{ code: "unknown_op" }, /batolin hub user add mick --line apps/],
  ] as const) {
    const refuse = () => new RequestError({ message: "x", ...error });
    await assert.rejects(run({ refuse }), said);
  }
  await assert.rejects(run({ values: { open: ["A b"] } }), UsageError);
});

// Fails if one that a session asked for looks like the owner's own.
it("listed: which a session asked for, and where somebody waits", () => {
  const one = {
    id: "i",
    name: "mick",
    line: "apps",
    created: 1,
    expires: 1.9e12,
    device_name: "d",
  };
  const own = { ...one, by_session: false, seat: null, asking: 0 };
  assert.deepEqual(admissionLines([], "en"), []);
  assert.equal(admissionLines([own], "en").length, 2);
  const text = admissionLines([{ ...one, by_session: true, seat: "lin-desk", asking: 1 }], "en");
  assert.match(text.join("\n"), /session lin-desk asked for it[\s\S]*batolin invite admit mick/);
});
