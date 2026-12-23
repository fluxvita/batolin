import type { TestContext } from "node:test";
import type { Client, RequestError } from "../../src/client.ts";
import { connect, testDeclaration } from "../helpers.ts";
import type { Device } from "./devices.ts";

// Sessions of a host on a device of devices.ts, open and claimed as the seats they are named
// after: a stand-in host's, its adapter and the sessions' own connections in the test's process,
// to the device's local process as it runs.

export interface Session {
  /**
   * Its own connection, as a hook of the host has it: made anew, by the same session's marker and
   * nothing else, when the local process closed the one before (its instance replaced, 4.14
   * caller_changed), as a host's next command would.
   */
  client(): Promise<Client>;
  /** How often the local process has closed it. */
  closed(): number;
  /** "ok", or the refusal's code. */
  send(subject: string, body: string): Promise<string>;
}

/** A session on `d` for each of `seats`, named `<line>:<seat>`. */
export async function sessions(
  t: TestContext,
  d: Device,
  line: string,
  seats: string[],
): Promise<Record<string, Session>> {
  const version = "0.0.0-test";
  const capabilities = { push: [], confirms: false };
  const adapter = await connect(d.home, {
    client: { kind: "adapter", version },
    adapter: testDeclaration("testhost", {
      default_capabilities: { push: [], take: [], confirms: false },
    }),
  });
  t.after(() => adapter.close());
  await adapter.stream("adapter.attach", {}, () => {});
  // Pids above any a system gives (Linux: 2^22 at most): a caller is known as a session by its
  // process too, so a command here that happened to be given one of these would be refused as one.
  const open = seats.map((s, i) => ({ session_id: `s-${s}`, pid: 2 ** 22 + 1 + i, seat: s }));
  await adapter.request("adapter.sessions", {
    listed: [{}],
    sessions: open.map(({ seat, ...s }) => ({
      ...s,
      name: `${line}:${seat}`,
      status: "idle",
      state: null,
      host_env: {},
    })),
  });
  const out: Record<string, Session> = {};
  for (const { seat, ...s } of open) {
    await adapter.request("adapter.claim", { line, seat, ...s, host_env: {}, capabilities });
    let closed = 0;
    let over = false;
    let now: Client | null = null;
    t.after(() => {
      over = true;
      now?.close();
    });
    const client = async () => {
      if (now !== null) return now;
      const c = await connect(d.home, {
        client: { kind: "hook", version },
        line,
        sessionHint: { host: "testhost", session_id: s.session_id },
      });
      c.onClose(() => {
        if (!over) closed += 1;
        now = null;
      });
      now = c;
      return c;
    };
    await client();
    out[seat] = {
      client,
      closed: () => closed,
      send: async (subject, body) =>
        (await client()).request("msg.publish", { subject, body }).then(
          () => "ok",
          (e: RequestError) => e.code ?? "disconnected",
        ),
    };
  }
  return out;
}
