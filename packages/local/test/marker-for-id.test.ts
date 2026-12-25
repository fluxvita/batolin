import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { COMMANDS, main } from "../src/cli/main.ts";
import { MARKERS_KEPT } from "../src/local/given-markers.ts";
import type { LocalProcess } from "../src/local/process.ts";
import type { StoredMessage } from "../src/local/store/store.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot, type RawConn } from "./helpers.ts";
import { code, ok, world } from "./world.ts";

assertNotRoot();

// A message's marker, the eight characters after "<<<", given where its id is asked for (4.6
// "文本里出现的两条命令"): refused still, but with the id it stands for.

const TAKES: Capabilities = { push: [], take: ["turn", "passive"], confirms: false };
const said = (f: Record<string, unknown>) =>
  String((f["error"] as { message?: unknown } | undefined)?.message);

async function rig(t: TestContext) {
  const w = await world(t);
  const [dev, qa, orch] = [
    await w.seat("dev", TAKES),
    await w.seat("qa", TAKES),
    await w.seat("orch", TAKES),
  ];
  const send = async (seat: string, body = "look at the build") =>
    ok(await orch.request("msg.publish", { subject: `seat.${seat}`, body }))["id"] as string;
  /** What `conn`'s seat takes at its turn's start: the markers in it, in order. */
  const take = async (conn: RawConn) => {
    const { batches } = ok(await conn.request("inbox.take", { at: "turn_start" })) as {
      batches: { text: string }[];
    };
    return batches.flatMap((b) => [...b.text.matchAll(/^<<< ([0-9a-f]{8})$/gm)].map((m) => m[1]));
  };
  const get = (conn: RawConn, message_id: unknown, more: object = {}) =>
    conn.request("msg.get", { message_id, ...more });
  const short = (id: string) => w.store.shortId("default", id);
  const cli = async (argv: string[], seat = "dev") => {
    const { credential } = w.store.identities.issueCredential("seat", "default", seat);
    let err = "";
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    stdout.resume();
    stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    const env = {
      ...{ BATOLIN_HOME: w.sb.home, HOME: w.sb.home, PATH: "/usr/bin:/bin" },
      BATOLIN_CREDENTIAL: credential,
    };
    const io = { env, stdin: Readable.from(["it is green\n"]), stdout, stderr };
    const exit = await main(argv, { ...io, inHostSession: async () => false }, COMMANDS);
    await new Promise((r) => setImmediate(r));
    return { code: exit, err };
  };
  return { w, dev, qa, send, take, get, short, cli };
}

describe("a marker given for an id", () => {
  // Fails if it is taken for the id, or refused without saying which message's it is and what to run:
  // of one it took, and of one it got with msg get.
  it("reply and msg get: refused, with the id and the command", async (t) => {
    const r = await rig(t);
    const id = await r.send("dev");
    const [marker] = await r.take(r.dev);
    const is = `${marker} is the marker of a message, not its id:`;
    const replied = await r.cli(["reply", marker as string]);
    assert.notEqual(replied.code, 0);
    assert.equal(replied.err, `batolin: not_found: ${is} batolin reply ${r.short(id)}\n`);
    const got = await r.cli(["msg", "get", marker as string]);
    assert.equal(got.err, `batolin: not_found: ${is} batolin msg get ${r.short(id)}\n`);
    const { text } = ok(await r.get(r.dev, id, { as: "text" })) as { text: string };
    const again = /^<<< ([0-9a-f]{8})$/m.exec(text)?.[1] as string;
    assert.notEqual(again, marker);
    for (const m of [marker, again, again.toUpperCase()]) {
      const no = await r.get(r.dev, m);
      assert.deepEqual([code(no), said(no).endsWith(`: ${r.short(id)}`)], ["not_found", true], m);
    }
    // As send --reply-to and dsh's tool give it.
    const p = { subject: "seat.orch", body: "x", reply_to: marker };
    const sent = await r.dev.request("msg.publish", p);
    assert.deepEqual([code(sent), said(sent)], ["not_found", `${is} ${r.short(id)}`]);
  });

  // Fails if a seat learns anything of a message by a marker of another seat's.
  it("another seat's: not found, nothing said of it", async (t) => {
    const r = await rig(t);
    await r.send("dev");
    const [marker] = await r.take(r.dev);
    const no = await r.get(r.qa, marker);
    assert.deepEqual([code(no), said(no)], ["not_found", `no message ${marker}`]);
    assert.equal(said(await r.get(r.qa, "0a0b0c0d")), "no message 0a0b0c0d", "as one of none");
  });

  // Fails if a marker goes before an id that ends the same; or a message gone since is named.
  it("an id first; a message that is no more is not named", async (t) => {
    const r = await rig(t);
    const other = await r.send("dev", "the other");
    const m = r.w.store.getMessage(other) as StoredMessage;
    const id = `${other.slice(0, 18)}4BE21C07`;
    r.w.store.accept({ ...m, id, body: "by its id" }, []);
    r.w.store.messaging.insertDeliveries(id, "default", [
      { seat: "dev", sender: "seat:orch", bytes: 9, ceiling: "turn" },
    ]);
    const { markers } = r.w.local.messages as NonNullable<LocalProcess["messages"]>;
    markers.gave("default", "dev", [
      ["4be21c07", other],
      ["0badcafe", "01JDZ3K8Q2V7W5M9T4N6B1ABCD"],
    ]);
    assert.equal(ok(await r.get(r.dev, "4be21c07"))["id"], id);
    assert.equal(said(await r.get(r.dev, "0badcafe")), "no message 0badcafe");
  });

  // Fails if they are kept without end, or the latest go first.
  it("the last ones of a seat's", async (t) => {
    const r = await rig(t);
    const id = await r.send("dev");
    const { markers } = r.w.local.messages as NonNullable<LocalProcess["messages"]>;
    const hex = (n: number) => n.toString(16).padStart(8, "0");
    for (let i = 0; i <= MARKERS_KEPT; i++) markers.gave("default", "dev", [[hex(i), id]]);
    const of = (n: number) => markers.messageOf("default", "dev", hex(n));
    assert.deepEqual([of(0), of(1), of(MARKERS_KEPT)], [null, id, id]);
  });
});
