// batolin's dsh plugin (4.11 "dsh": 人自己开的会话·经插件), as the files `batolin account add
// --host dsh --profile <name>` writes and then installs with `dsh plugin --profile <name> add
// file:<dir>`. It runs inside a dsh process (dsh's web, say) and connects to the dsh adapter over
// `<data dir>/dsh-plugin.sock` (plugin-channel.ts). It only reports what the process shows and
// brings in what the adapter hands it; claiming is the adapter's (4.2).
//
// Every message it writes into a session has the source `plugin:batolin`, given by one constant
// and one function: the bare kind `plugin` would make the woken turn end with an error and stick
// in the inbox (research/dsh-probes §8). A guardrail, with a test that every message sent has it.

import { PLUGIN_SOURCE } from "./transcript.ts";

/** The plugin's package name, as dsh records it in the profile's package.json. */
export const PLUGIN_PACKAGE = "batolin-dsh-plugin";

/** The plugin's files by name, for batolin `version`. */
export function pluginFiles(version: string): Record<string, string> {
  return {
    "package.json": `${JSON.stringify(
      {
        name: PLUGIN_PACKAGE,
        version,
        private: true,
        type: "module",
        main: "index.js",
        description: "batolin's dsh plugin: claims sessions titled <line>:<seat> for batolin.",
        engines: { dsh: ">=0.3.0 <0.4.0" },
        peerDependencies: { "@deepseek-ai/dsh-llm": ">=0.3.0 <0.4.0" },
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
        files: ["index.js", "cordis.patch.yml"],
      },
      null,
      2,
    )}\n`,
    "cordis.patch.yml": `- insert:\n    - id: batolin\n      name: '${PLUGIN_PACKAGE}'\n`,
    "index.js": pluginSource(version),
  };
}

function pluginSource(version: string): string {
  return `// batolin's dsh plugin ${version}: written by batolin account add --host dsh; do not edit.
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createUserMessage } from "@deepseek-ai/dsh-llm";

export const name = "batolin";
export const VERSION = ${JSON.stringify(version)};
/** The source of every message this plugin writes into a session. Never the bare "plugin". */
export const SOURCE = ${JSON.stringify(PLUGIN_SOURCE)};
/** Backoff while the adapter cannot be reached: from 1 s, doubling, at most 60 s (4.11). */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 60000;

/** The one way this plugin makes a message: always with SOURCE. */
export function batolinMessage(text) {
  return createUserMessage({ content: [{ type: "text", text }], source: { kind: SOURCE } });
}

function profileOf(argv) {
  const i = argv.indexOf("--profile");
  if (i >= 0 && typeof argv[i + 1] === "string") return argv[i + 1];
  const first = argv[2];
  return typeof first === "string" && !first.startsWith("-") ? first : null;
}

export function apply(ctx, config = {}) {
  const env = config.env ?? process.env;
  const socketPath =
    config.socketPath ?? join(env.BATOLIN_HOME || join(homedir(), ".batolin"), "dsh-plugin.sock");
  const dshHome = env.DSH_HOME || join(homedir(), ".dsh");
  const profile = config.profile ?? profileOf(process.argv);
  const agents = new Map();
  let socket = null;
  let ready = false;
  let timer = null;
  let stopped = false;
  const retryMin = config.retryMs ?? RETRY_MIN_MS;
  const retryMax = config.retryMaxMs ?? RETRY_MAX_MS;
  let retry = retryMin;

  const send = (m) => {
    if (socket !== null && ready) socket.write(JSON.stringify(m) + "\\n");
  };
  const titleOf = (agent) => {
    try {
      return ctx.get("sessionTitle")?.get(agent.session)?.title ?? null;
    } catch {
      return null;
    }
  };
  const sessions = () => {
    const list = [];
    for (const [id, s] of agents) {
      list.push({
        session_id: id,
        title: s.title,
        status: s.agent.status === "running" ? "running" : "idle",
        cwd: typeof s.agent.session?.cwd === "string" ? s.agent.session.cwd : null,
      });
    }
    send({ type: "sessions", sessions: list });
  };

  const deliver = async (m) => {
    const s = agents.get(m.session_id);
    const answer = (ok, error) =>
      send({ type: "delivered", delivery_id: m.delivery_id, ok, ...(error ? { error } : {}) });
    if (s === undefined) return answer(false, "no_session");
    try {
      const message = batolinMessage(String(m.text));
      // now: after the current step, within the turn; turn (or idle): a new turn, woken.
      if (m.mode === "now" && s.agent.status === "running") s.agent.steer(message);
      else s.agent.followup(message);
      await ctx.get("sessions").flush(s.agent.session);
      answer(true);
    } catch (error) {
      answer(false, String(error?.message ?? error).slice(0, 200));
    }
  };

  const open = () => {
    if (stopped) return;
    timer = null;
    const s = connect(socketPath);
    socket = s;
    let buffer = "";
    s.setEncoding("utf8");
    s.on("connect", () => {
      s.write(JSON.stringify({ type: "hello", version: VERSION, dsh_home: dshHome, profile, pid: process.pid }) + "\\n");
    });
    s.on("data", (chunk) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\\n"); nl >= 0; nl = buffer.indexOf("\\n")) {
        let m;
        try {
          m = JSON.parse(buffer.slice(0, nl));
        } catch {
          m = null;
        }
        buffer = buffer.slice(nl + 1);
        if (m === null || typeof m !== "object") continue;
        if (m.type === "hello") {
          if (m.ok !== true) {
            // Another version: not retried until this process starts again.
            stopped = true;
            s.end();
            return;
          }
          ready = true;
          retry = retryMin;
          sessions();
        } else if (m.type === "deliver" && ready) {
          void deliver(m);
        }
      }
    });
    // Never waited on: what the session does goes on whether batolin is there or not.
    const again = () => {
      if (socket === s) {
        socket = null;
        ready = false;
      }
      if (!stopped && timer === null) {
        timer = setTimeout(open, retry);
        timer.unref?.();
        retry = Math.min(retry * 2, retryMax);
      }
    };
    s.on("error", again);
    s.on("close", again);
  };

  ctx.on("agent/created", ({ agent }) => {
    const id = agent.session?.id;
    if (typeof id !== "string") return;
    agents.set(id, { agent, title: titleOf(agent) });
    sessions();
  });
  ctx.on("agent/disposed", ({ agent }) => {
    const id = agent.session?.id;
    if (typeof id === "string" && agents.get(id)?.agent === agent) {
      agents.delete(id);
      sessions();
    }
  });
  ctx.on("agent/status", () => sessions());
  ctx.on("session/event", (session, event) => {
    const id = session?.id;
    const s = typeof id === "string" ? agents.get(id) : undefined;
    if (s === undefined || event === null || typeof event !== "object") return;
    if (event.type === "session/title" && typeof event.data?.title === "string") {
      s.title = event.data.title;
      sessions();
    } else if (event.type === "turn/end") {
      send({ type: "turn/end", session_id: id, reason: event.data?.reason?.kind ?? null });
    } else if (event.type === "approval/asked" || event.type === "approval/decided") {
      send({ type: event.type, session_id: id, tool: event.data?.toolName ?? null, call_id: event.data?.callId ?? null });
    }
  });
  ctx.on("dispose", () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    socket?.destroy();
  });
  open();
}
`;
}
