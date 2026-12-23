import assert from "node:assert/strict";
import { type Device, type Devices, PASS } from "./devices.ts";

// The steps the tests of several devices share (devices.ts), each as a person takes it: the hub
// started on box, laptop joined to it, the line team on both, a seat.

const PASSPHRASE = /Passphrase of this device's confirm key, to confirm it: $/;
const CONFIRM_NOW = /Confirm it now with this device's confirm key\?.*\[y\/r\/N\] $/;

/** The line's status as `batolin status` gives it: the seats, by name. */
export async function seats(d: Device): Promise<Map<string, string | null>> {
  const r = await d.json<{ seat: string; device_name?: string | null }[]>(["status", "team"]);
  return new Map(r.map((s) => [s.seat, s.device_name ?? null]));
}

export interface Cloud {
  state: string;
  lines: string[];
}
export const cloud = async (d: Device) =>
  (await d.json<{ cloud: Cloud }>(["local", "status"])).cloud;

/** A proposal confirmed on the spot: "y", then the passphrase. */
export const CONFIRMED = [
  { when: CONFIRM_NOW, type: "y" },
  { when: PASSPHRASE, type: PASS },
];

/** Waits until `d`'s local process is connected to the hub. */
export const connected = (all: Devices, d: Device) =>
  all.wait(`${d.name} connected`, async () =>
    (await cloud(d)).state === "connected" ? true : null,
  );

/** Each device's local process started, as batolin start leaves it. */
export function localsUp(all: Devices, ds: Device[]): Promise<void> {
  return all.step("each device's local process started, by a command", async () => {
    // As after batolin start: hub start does not start box's.
    for (const d of ds) await d.ok(["line", "ls"]);
  });
}

/** `box` made the hub, on 127.0.0.1:`port` only, and connected to it. */
export function hubUp(all: Devices, box: Device, port: number): Promise<void> {
  return all.step("hub start on box, on 127.0.0.1 only", async () => {
    await box.ok(
      // --allow-idle-sleep: the tests' hub does not hold this computer awake.
      ["hub", "start", "--listen", `127.0.0.1:${port}`, "--same-user", "--allow-idle-sleep"],
      {
        answers: [
          { when: /The administrator's account name: $/, type: "julian" },
          { when: /Passphrase for this device's confirm key: $/, type: PASS },
          { when: /Passphrase for this device's confirm key, again: $/, type: PASS },
        ],
      },
    );
    const { listen } = await box.json<{ listen: string[] }>(["hub", "status"]);
    if (listen.length !== 1 || listen[0] !== `127.0.0.1:${port}`) {
      await box.cli(["hub", "stop"]);
      assert.fail(`the hub listened on ${listen.join(", ")}: stopped`);
    }
    // hub start returns before this device is connected to it; approving needs that.
    await connected(all, box);
  });
}

/** `laptop` joined to the hub at `port`, approved on `box`, the check codes compared. */
export function joined(all: Devices, box: Device, laptop: Device, port: number): Promise<void> {
  return all.step("laptop joins, box approves, the check codes the same", async () => {
    const approve = (userCode: string, shown: string) =>
      box.ok(["device", "approve", userCode], {
        answers: [
          {
            when: /Is "(.+)" at hand, and does it show the check code (\S+)\? \[y\/N\] $/,
            type: (m) => {
              assert.deepEqual([m[1], m[2]], ["laptop", shown], "as laptop shows it");
              return "y";
            },
          },
          { when: PASSPHRASE, type: PASS },
        ],
      });
    const ran = await laptop.ok(
      ["device", "join", "--name", "laptop", "--lan", `127.0.0.1:${port}`],
      {
        answers: [
          { when: /A passphrase for this device's confirm key \(.*\): $/, type: PASS },
          { when: /A passphrase for this device's confirm key \(.*\), again: $/, type: PASS },
          {
            when: /This device was approved into the account (\S+)\. Is it yours\? \[y\/N\] $/,
            type: (m) => {
              assert.equal(m[1], "lan:julian");
              return "y";
            },
          },
        ],
        onOutput: (text) => {
          const now = /^Check code .*: (\S+)\n[\s\S]*?batolin device approve (\S+)\n/m.exec(text);
          if (now !== null) return approve(now[2] as string, now[1] as string);
          // As batolin up to 0.2.1 says it: some of these run one on this end.
          const m = /user code .*: +(\S+)\n +check code .*: +(\S+)\n/.exec(text);
          return m === null ? null : approve(m[1] as string, m[2] as string);
        },
      },
    );
    assert.match(ran.stdout, /joined the LAN hub .* connected/);
    const listed = async (d: Device) =>
      (await d.json<{ name: string; check_code: string }[]>(["device", "list"]))
        .map((x) => `${x.name} ${x.check_code}`)
        .sort();
    const onBox = await listed(box);
    assert.ok(onBox.length >= 2, onBox.join(", "));
    assert.deepEqual(await listed(laptop), onBox, "the same devices, the same check codes");
  });
}

/** The line team, shared from `box`, `laptop` in it. */
export function teamShared(all: Devices, box: Device, laptop: Device): Promise<void> {
  return all.step("team shared from box, laptop added", async () => {
    await box.ok(["line", "init", "team"]);
    await box.ok(["line", "share", "team"], { answers: CONFIRMED });
    await laptop.ok(["device", "lines", "add", "team"], { answers: CONFIRMED });
    for (const d of [box, laptop]) {
      assert.deepEqual((await d.json<{ lines: string[] }>(["device", "lines"])).lines, ["team"]);
    }
  });
}

/** Seat `name` registered on team on `d`: what a command run as it is given. */
export async function seat(d: Device, name: string) {
  const r = await d.json<{ credential: string }>(["seat", "register", `team:${name}`]);
  return { env: { BATOLIN_CREDENTIAL: r.credential } };
}
