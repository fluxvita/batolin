// What OpenCode has for a session here, before one is begun: asked of one server of its own, which
// listens on this computer, asks for a password made for it, and ends with its input. Its plugins
// are waited for: only then are all logins listed (2.6.7).

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Agent, get as httpGet } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

/** What is looked at. The configuration may hold the person's keys: never logged, never passed on. */
export interface Seen {
  config: unknown;
  agents: unknown;
  /** The logins that bring settings of their own; null when that is not known. */
  accounts: readonly string[] | null;
}

/** Looks, with this environment; null when OpenCode does not answer in time, or not as it is known. */
export type Look = (env: Record<string, string>) => Promise<Seen | null>;

const LOOK_MS = 30_000;
const GRACE_MS = 3_000;
const LINE_BYTES = 64 * 1024;
const ANSWER_BYTES = 16 * 1024 * 1024;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** A list, by itself or as an answer's `data`. */
const listIn = (v: unknown): unknown[] | null => {
  const list = isObject(v) ? v["data"] : v;
  return Array.isArray(list) ? list : null;
};

/**
 * The logins that bring settings of their own: OpenCode's account, and a server's (its address is
 * the id). Null when OpenCode's own is not among what it lists: then it is not known.
 */
const ACCOUNT = "opencode";
function accountsIn(integrations: unknown): string[] | null {
  const all = listIn(integrations)?.filter(isObject) ?? [];
  if (!all.some((x) => x["id"] === ACCOUNT)) return null;
  return all
    .filter((x) => (listIn(x["connections"]) ?? []).length > 0)
    .map((x) => String(x["id"]))
    .filter((id) => id === ACCOUNT || /^https?:/i.test(id));
}

export function looking(seat: { exe: string; cwd: string }, signal: AbortSignal): Look {
  return async (env) => {
    const password = randomBytes(32).toString("base64url");
    const child = spawn(seat.exe, ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: seat.cwd,
      env: { ...env, OPENCODE_PASSWORD: password },
      // Its error output is its log, and may have secrets in it: not read.
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
    });
    const gone = new Promise<null>((done) => {
      child.on("error", () => done(null));
      child.on("exit", () => done(null));
    });
    const stop = AbortSignal.any([signal, AbortSignal.timeout(LOOK_MS)]);
    try {
      const url = await Promise.race([ready(child.stdout, stop), gone]);
      if (url === null) return null;
      const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
      const get = async (what: string): Promise<unknown> => {
        const from = new URL(`/api/${what}`, url);
        from.searchParams.set("location[directory]", seat.cwd);
        return JSON.parse(await body(from, authorization, stop));
      };
      // None is listed until all of its own have begun, the account's among them.
      while ((listIn(await get("plugin")) ?? []).length === 0) {
        await wait(50, undefined, { signal: stop });
      }
      const [config, agents, integrations] = await Promise.all(
        ["config", "agent", "integration"].map(get),
      );
      return {
        config: listIn(config),
        agents: listIn(agents),
        accounts: accountsIn(integrations),
      };
    } catch {
      return null;
    } finally {
      child.stdin?.end();
      const kill = (s: NodeJS.Signals) => {
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
        try {
          process.kill(-child.pid, s);
        } catch {
          // Gone already.
        }
      };
      const late = setTimeout(() => kill("SIGKILL"), GRACE_MS);
      if (signal.aborted) kill("SIGTERM");
      await gone;
      clearTimeout(late);
    }
  };
}

/**
 * What is there. By an agent of its own, never `fetch`: that, and the one all requests share, go
 * through a proxy where the environment names one, which would get the password and what is read.
 */
function body(from: URL, authorization: string, signal: AbortSignal): Promise<string> {
  const agent = new Agent();
  return new Promise<string>((resolve, reject) => {
    const asked = httpGet(from, { agent, headers: { authorization }, signal }, (r) => {
      const parts: Buffer[] = [];
      let size = 0;
      r.on("data", (part: Buffer) => {
        size += part.length;
        if (size > ANSWER_BYTES) r.destroy(new Error("too long an answer"));
        else parts.push(part);
      });
      r.on("error", reject);
      r.on("end", () => {
        if (r.statusCode === 200) resolve(Buffer.concat(parts).toString("utf8"));
        else reject(new Error(`answered ${r.statusCode}`));
      });
    });
    asked.on("error", reject);
  }).finally(() => agent.destroy());
}

/** Where it listens, from the first line it writes; null for none, or not on this computer. */
async function ready(out: NodeJS.ReadableStream | null, signal: AbortSignal): Promise<URL | null> {
  if (out === null) return null;
  const line = await new Promise<string | null>((done) => {
    let text = "";
    out.on("data", (chunk: Buffer) => {
      if (text.length > LINE_BYTES) return;
      text += String(chunk);
      const end = text.indexOf("\n");
      if (end >= 0) done(text.slice(0, end));
    });
    out.on("close", () => done(null));
    signal.addEventListener("abort", () => done(null), { once: true });
  });
  try {
    const said: unknown = JSON.parse(line ?? "");
    const url = new URL(isObject(said) ? String(said["url"]) : "");
    return url.protocol === "http:" && url.hostname === "127.0.0.1" ? url : null;
  } catch {
    return null;
  }
}
