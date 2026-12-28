import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type Client, RequestError } from "../../src/client.ts";
import { connect, testDeclaration } from "../helpers.ts";
import type { Device } from "./devices.ts";
import { HOST } from "./root.ts";

// A host of a test's own on a device of devices.ts, whose sessions are opened, closed, resumed and
// copied as a person does it: each open one a process of its own (host-session.ts) that runs
// batolin's commands itself, listed by the host's adapter with its id, process and name. Beside
// sessions.ts, whose sessions are connections of the test's: there nothing is told by process.

const PROCESS = fileURLToPath(new URL("./host-session.ts", import.meta.url));
const VERSION = "0.0.0-test";

export interface HostSession {
  id: string;
  pid: number;
  /** Runs `batolin <argv>` in the session. */
  cli(argv: string[], input?: string): Promise<{ code: number | null; all: string }>;
  /** As cli; fails unless it exits 0. */
  ok(argv: string[], input?: string): Promise<string>;
  /** Named anew in the host (/rename). */
  rename(name: string): Promise<void>;
  /**
   * Its conversation cleared (/clear): the same process and name, and `to` for its id. Told by the
   * session, and listed so by the host, whichever is `first`.
   */
  clear(to: string, first: "told" | "listed"): Promise<void>;
  /** Ended, its process gone and it no longer listed: the person closed it. */
  close(): Promise<void>;
}

interface Instance {
  line: string;
  seat: string;
  instance: string;
  session_id: string;
}

export interface Host {
  /** A session opened: `id` again for one resumed, another for a new one, or a copy. */
  open(id: string, name: string): Promise<HostSession>;
  /** Its adapter connected to the device's local process, again after another one started. */
  attach(): Promise<void>;
  /** Its sessions listed once more, as its adapter does all along. */
  list(): Promise<void>;
}

export async function host(t: TestContext, d: Device): Promise<Host> {
  const open = new Map<string, { pid: number; name: string }>();
  let adapter: Client | null = null;
  /** The seats' instances its adapter answers for, as it is told. */
  let instances: Instance[] = [];

  const list = async () => {
    assert.ok(adapter !== null);
    await adapter.request("adapter.sessions", {
      listed: [{}],
      sessions: [...open].map(([session_id, s]) => ({
        ...{ session_id, ...s, status: "idle", state: null, host_env: {} },
      })),
    });
    // As each host's adapter does: one named <line>:<seat> is claimed as that, at every list.
    for (const [session_id, { pid, name }] of open) {
      const [, line, seat] = /^([a-z0-9_-]+):([a-z0-9_-]+)$/.exec(name) ?? [];
      if (line === undefined || seat === undefined) continue;
      const capabilities = { push: [], confirms: false };
      await adapter
        .request("adapter.claim", {
          ...{ session_id, pid, line, seat },
          host_env: {},
          capabilities,
        })
        .catch((e: unknown) => {
          // Held for another, or by another: asked again at the next one.
          if (!(e instanceof RequestError)) throw e;
        });
    }
  };
  const attach = async () => {
    adapter?.close();
    adapter = await connect(d.home, {
      client: { kind: "adapter", version: VERSION },
      adapter: testDeclaration(HOST),
    });
    await adapter.stream("adapter.attach", {}, (e) => {
      if (e.event === "instances") instances = e["instances"] as Instance[];
      if (e.event === "assigned") instances.push(e as unknown as Instance);
    });
    await list();
  };
  t.after(() => adapter?.close());
  await attach();

  return {
    attach,
    list,
    open: async (id, name) => {
      assert.ok(!open.has(id), `${id} is open`);
      const child = spawn(process.execPath, [PROCESS], {
        env: d.environment(),
        stdio: ["pipe", "pipe", "inherit"],
      });
      d.started(child);
      const gone = once(child, "exit");
      const lines = createInterface({ input: child.stdout });
      await once(lines, "line");
      const waiting = new Map<number, (r: { code: number | null; all: string }) => void>();
      lines.on("line", (l) => {
        const r = JSON.parse(l) as { id: number; code: number; stdout: string; stderr: string };
        waiting.get(r.id)?.({ code: r.code, all: r.stdout + r.stderr });
        waiting.delete(r.id);
      });
      let n = 0;
      const ask = (what: { argv?: string[]; input?: string; cleared?: string }) =>
        new Promise<{ code: number | null; all: string }>((resolve, reject) => {
          n += 1;
          waiting.set(n, resolve);
          void gone.then(() => reject(new Error(`${id} ended during ${JSON.stringify(what)}`)));
          child.stdin.write(`${JSON.stringify({ id: n, ...what })}\n`);
        });
      const cli = (argv: string[], input = "") => ask({ argv, input });
      const pid = child.pid as number;
      /** Its id now: another once its conversation is cleared. */
      let now = id;
      open.set(id, { pid, name });
      await list();
      return {
        id,
        pid,
        cli,
        ok: async (argv, input) => {
          const r = await cli(argv, input);
          assert.equal(r.code, 0, `batolin ${argv.join(" ")} in ${id}:\n${r.all}`);
          return r.all;
        },
        rename: async (to) => {
          open.set(now, { pid, name: to });
          await list();
        },
        clear: async (to, first) => {
          const told = async () => {
            const r = await ask({ cleared: to });
            assert.equal(r.code, 0, r.all);
          };
          const listed = async () => {
            const { name: called } = open.get(now) as { name: string };
            open.delete(now);
            now = to;
            open.set(now, { pid, name: called });
            await list();
          };
          for (const f of first === "told" ? [told, listed] : [listed, told]) await f();
        },
        close: async () => {
          child.stdin.end();
          await gone;
          open.delete(now);
          await list();
          for (const i of instances.filter((x) => x.session_id === now)) {
            const { line, seat, instance } = i;
            await adapter?.request("adapter.exited", { line, seat, instance });
          }
          instances = instances.filter((x) => x.session_id !== now);
        },
      };
    },
  };
}
