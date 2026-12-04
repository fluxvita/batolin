// Test helper: accepts `count` messages into the store at argv[2]; on the last one, kills
// this process (SIGKILL) at the fault point argv[3] ("mid" or "after"). Prints nothing.
import { Store, storeFaults } from "../../src/local/store/store.ts";
import { ulid } from "../../src/ulid.ts";

const [, , path, point, countArg] = process.argv;
const count = Number(countArg);
const store = Store.open(path as string);
for (let n = 1; n <= count; n++) {
  if (n === count) {
    const die = () => process.kill(process.pid, "SIGKILL");
    if (point === "mid") storeFaults.midAccept = die;
    else storeFaults.afterCommit = die;
  }
  store.accept({
    id: ulid(),
    line: "default",
    ts: new Date().toISOString(),
    subject: "seat.dev",
    from: { kind: "seat", name: "orch", instance: "1.1" },
    origin: "session",
    deliver: "now",
    reply_to: null,
    refs: [],
    sig: null,
    body: `message ${n}`,
  });
}
process.exit(0); // not reached: killed on the last message
