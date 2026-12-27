// What is looked at before the real program of a host is started that is no Node.js program (#891):
// real-dsh.ts holds dsh by its Node.js, and nothing of these tests can hold another. Where they are
// run has to: away from every other computer, from the person's own files, and from their logins.
//
// It is asked, never tried out: nothing is sent, written or read. One thing found open fails, and no
// host is started. What is asked about is the person's, by the system's own record of them: HOME
// is the test's.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { connect, type NetConnectOpts } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { homeNotWritable } from "./host.ts";

/** Where the hosts keep a person's login, settings and conversations; batolin's own beside them. */
const LOGINS = [
  ...[".claude", ".claude.json", ".claude-accounts", ".codex", ".gemini", ".dsh", ".batolin"],
  ...[".config/opencode", ".local/share/opencode", ".local/state/opencode", ".cache/opencode"],
  ".opencode",
];

/** Of macOS: the keychain, where Claude Code and Antigravity keep theirs. */
const KEYCHAIN = ["com.apple.SecurityServer", "com.apple.securityd.xpc"];
/**
 * By these another computer is reached though nothing connects to it: something told by a name that is
 * looked up, or a proxy of this computer's that the system's settings name.
 */
const NAMES = [
  "com.apple.dnssd.service",
  "com.apple.SystemConfiguration.configd",
  "com.apple.SystemConfiguration.DNSConfiguration",
  // Certificates are checked by these, which fetch what they need for it.
  ...["com.apple.trustd", "com.apple.trustd.agent"],
];
/** The other way to look up a name on macOS. */
const NAMES_SOCKET = "/private/var/run/mDNSResponder";
/** One that is there for every program: were it not, that nothing is found would say nothing. */
const THERE = "com.apple.system.notification_center";

/** Whether a system service can be reached: looked up, not talked to. */
const SERVICE = `
import ctypes, sys
lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
port = ctypes.c_uint32.in_dll(lib, "bootstrap_port")
got = ctypes.c_uint32(0)
for name in sys.argv[1:]:
    print("there" if lib.bootstrap_look_up(port, name.encode(), ctypes.byref(got)) == 0 else "held")
`;

const REFUSED = ["EPERM", "EACCES"];
const codeOf = (e: unknown) => String((e as NodeJS.ErrnoException).code);

/** What comes of connecting: nothing is said, and it is ended at once. */
const reaches = (to: NetConnectOpts) =>
  new Promise<string>((done) => {
    const socket = connect(to);
    const end = (what: string) => {
      socket.destroy();
      done(what);
    };
    socket.setTimeout(3_000, () => end("no answer"));
    socket.once("connect", () => end("connected"));
    socket.once("error", (e) => end(codeOf(e)));
  });

/** What is open that is not to be; empty where a host's program can be run. */
export async function open(): Promise<string[]> {
  const found: string[] = [];
  for (const [host, from] of [
    ["192.0.2.7", "127.0.0.1"],
    ["2001:db8::7", "::1"],
  ] as const) {
    // An address for documentation (RFC 5737, 3849), from loopback: it could not leave if let.
    const how = await reaches({ host, port: 443, localAddress: from });
    if (!REFUSED.includes(how)) found.push(`another computer, ${host}: ${how}, not refused`);
  }
  const { homedir } = userInfo();
  for (const name of LOGINS) {
    const path = join(homedir, name);
    try {
      accessSync(path, constants.R_OK);
      found.push(`${path} can be read`);
    } catch (e) {
      // Not there: nothing of a login's to be read.
      if (![...REFUSED, "ENOENT"].includes(codeOf(e))) found.push(`${path}: ${codeOf(e)}`);
    }
  }
  try {
    homeNotWritable();
  } catch (e) {
    found.push((e as Error).message);
  }
  if (process.platform === "darwin") {
    const how = await reaches({ path: NAMES_SOCKET });
    if (!REFUSED.includes(how)) found.push(`${NAMES_SOCKET}: ${how}, not refused`);
    const asked = [THERE, ...KEYCHAIN, ...NAMES];
    assert.ok(existsSync("/usr/bin/python3"), "the system's services are asked about with it");
    const [there, ...rest] = execFileSync("/usr/bin/python3", ["-I", "-c", SERVICE, ...asked], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    if (there !== "there") found.push(`${THERE} is not found: that others are not says nothing`);
    for (const [i, name] of [...KEYCHAIN, ...NAMES].entries()) {
      if (rest[i] !== "held") found.push(`the service ${name} can be reached`);
    }
  }
  return found;
}

/** Fails where a program could reach another computer, the person's own files or their logins. */
export async function kept(): Promise<void> {
  assert.deepEqual(await open(), [], "run this where a program is held off from all of these");
}
