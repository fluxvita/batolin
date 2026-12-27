import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, UsageError } from "../src/cli/command.ts";
import { deviceList, deviceRevokeCommand } from "../src/cli/commands/device-list-revoke.ts";
import type { Client, RequestError } from "../src/client.ts";
import { Sandbox } from "./helpers.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

// `batolin device list` and `batolin device revoke` (4.13) against a stand-in local process: its
// cloud.devices, and cloud.propose on a public deployment (confirmed on its page).

const SELF = "S".repeat(43);
const LOST = "L".repeat(43);
const LISTED = [
  {
    device: SELF,
    name: "box",
    check_code: "AAAAA-BBBBB",
    self: true,
    last_seen: 0,
    revoked: false,
  },
  {
    device: LOST,
    name: "phone\u001b[2J",
    check_code: "CCCCC-DDDDD",
    self: false,
    last_seen: null,
    revoked: false,
  },
];

function run(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const sb = new Sandbox(t);
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const out: string[] = [];
  const results: unknown[] = [];
  let connected = 0;
  const client = {
    caller: { kind: "operator" },
    request: async (op: string, params: Record<string, unknown> = {}) => {
      asked.push({ op, params });
      if (op === "cloud.devices") return LISTED;
      if (op === "cloud.propose") {
        return { proposal_id: "P".repeat(22), confirm_url: "https://c.example/confirm/p" };
      }
      if (op === "cloud.proposal") return { state: "confirmed" };
      throw new Error(`not expected: ${op}`);
    },
  } as unknown as Client;
  const ctx = {
    env: { BATOLIN_HOME: sb.home, PATH: "/usr/bin:/bin", ...env },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: false,
    inHostSession: async () => false,
    language: async () => "en" as const,
    connect: async () => {
      connected++;
      return client;
    },
    emit: (r: unknown, text: () => string) => {
      results.push(r);
      out.push(text());
    },
    readStdin: async () => "",
  } as unknown as CommandContext;
  const revoke = (values: Record<string, unknown>, positionals: string[]) =>
    deviceRevokeCommand({ sleep: async () => {} }).run(ctx, {
      values: values as never,
      positionals,
    });
  return { ctx, asked, out, results, revoke, connected: () => connected };
}

describe("batolin device list (4.13)", () => {
  // Fails if the list is not given as cloud.devices has it (--json), or its text does not show
  // the name (as data), check code, this device, never connected, for each.
  it("each device: name, check code, this device, last seen", async (t) => {
    const r = run(t);
    await deviceList.run(r.ctx, { values: {} as never, positionals: [] });
    assert.deepEqual(r.results, [LISTED]);
    const text = r.out.join("\n");
    assert.match(text, /"box" {2}AAAAA-BBBBB {2}this device {2}last seen 1970-01-01 00:00/);
    assert.match(text, /CCCCC-DDDDD {2}last seen never connected/);
    assert.ok(!text.includes("\u001b"), "a name shown as data");
  });
});

describe("batolin device revoke (4.13, 5.10)", () => {
  // Fails if this device itself, by its name or its id, is anything but a usage error pointing
  // to device reset-key, with nothing submitted.
  it("this device: a usage error, reset-key", async (t) => {
    for (const [values, positionals] of [
      [{}, ["box"]],
      [{ id: SELF }, []],
    ] as const) {
      const r = run(t);
      await assert.rejects(
        r.revoke(values, [...positionals]),
        (e: unknown) => e instanceof UsageError && /device reset-key/.test(e.message),
      );
      assert.ok(!r.asked.some((a) => a.op === "cloud.propose"));
    }
  });

  // Fails if another device is not submitted as device.revoke by {device_name} or {device}, or
  // both (or neither) of a name and --id are taken.
  it("another device: device.revoke by its name or its id", async (t) => {
    const r = run(t);
    await r.revoke({}, ["phone"]);
    assert.deepEqual(r.asked.find((a) => a.op === "cloud.propose")?.params, {
      kind: "device.revoke",
      params: { device_name: "phone" },
    });
    const i = run(t);
    await i.revoke({ id: LOST }, []);
    assert.deepEqual(i.asked.find((a) => a.op === "cloud.propose")?.params, {
      kind: "device.revoke",
      params: { device: LOST },
    });
    await assert.rejects(run(t).revoke({ id: LOST }, ["phone"]), UsageError);
    await assert.rejects(run(t).revoke({}, []), UsageError);
  });

  // Fails if either command goes further than the environment in a session.
  it("in a session: not_allowed, nothing reached", async (t) => {
    const r = run(t, { CLAUDE_CODE_SESSION_ID: "s" });
    await assert.rejects(
      deviceList.run(r.ctx, { values: {} as never, positionals: [] }),
      (e: RequestError) => e.code === "not_allowed",
    );
    await assert.rejects(r.revoke({}, ["phone"]), (e: RequestError) => e.code === "not_allowed");
    assert.equal(r.connected(), 0);
  });
});
