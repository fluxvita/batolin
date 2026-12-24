// A stand-in host's session (host.ts), a process of its own: it runs batolin's commands as its own
// children, as a host's session runs what its agent asks for, and nothing else. By this alone the
// local process knows whose command it is (4.2): the command's process is below the session's.
//
// One JSON object a line on standard input, {id, argv, input}; one back for each. Or {id, cleared}:
// its conversation cleared, going on under that session id, which it tells the local process as the
// host's hook does (session.cleared, 4.14). Not by the hook itself: that gives up when this
// computer is too busy to start it in time.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Client } from "../../src/client.ts";
import { HOST } from "./root.ts";

const ENTRY = fileURLToPath(new URL("./entry.ts", import.meta.url));

const answer = (o: { id: number; code: number | null; stdout: string; stderr: string }) =>
  process.stdout.write(`${JSON.stringify(o)}\n`);

async function tellCleared(sessionId: string): Promise<string> {
  const client = await Client.connect({
    home: process.env["BATOLIN_HOME"] as string,
    client: { kind: "hook", version: "0.0.0-test" },
    sessionHint: { host: HOST, session_id: sessionId },
  });
  try {
    return JSON.stringify(await client.request("session.cleared", {}));
  } finally {
    client.close();
  }
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, argv, input, cleared } = JSON.parse(line) as {
      id: number;
      argv: string[];
      input: string;
      cleared?: string;
    };
    if (cleared !== undefined) {
      void tellCleared(cleared).then(
        (stdout) => answer({ id, code: 0, stdout, stderr: "" }),
        (err) => answer({ id, code: 1, stdout: "", stderr: String(err) }),
      );
      return;
    }
    const child = spawn(process.execPath, [ENTRY, ...argv], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      stderr += d;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("close", (code) => {
      answer({ id, code, stdout, stderr });
    });
  })
  .on("close", () => process.exit(0));
process.stdout.write("up\n");
