import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CloudFile } from "../../src/cloud/cloud-file.ts";
import { type Answer, type Device, type Devices, PASS } from "./devices.ts";

// The steps the tests of several devices share (devices.ts), each as a person takes it: the hub
// started on box, laptop joined to it, the line team on both, a seat.

// Up to 0.2.3 it is said to be this device's confirm key's: a released batolin may be asking.
export const PASSPHRASE =
  /(Your batolin passphrase on this computer|Passphrase of this device's confirm key), to confirm it( \(Enter alone: not now\))?: $/;
// Up to 0.2.3 a proposal of one's own is asked about first; since then the passphrase alone confirms
// it.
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
export const CONFIRMED: Answer[] = [
  { when: CONFIRM_NOW, type: "y", optional: true },
  { when: PASSPHRASE, type: PASS },
];

/** Asked before a line with the rules it started with is put on a hub (0064): Enter, yes. */
export const PUT_IT: Answer = {
  when: /Put "[^"]*" on the hub (?:of this computer|at \S+)\?[^◇]*$/,
  type: "",
};
/**
 * A line shared, whichever versions take part: asked about first, by this one, and confirmed with
 * the passphrase where the hub is another's or an earlier one's.
 */
export const SHARED: Answer[] = [
  ...[PUT_IT, ...CONFIRMED].map((a) => ({ ...a, optional: true as const })),
];

/** Waits until `d`'s local process is connected to the hub. */
export const connected = (all: Devices, d: Device, ms?: number) =>
  all.wait(
    `${d.name} connected`,
    async () => ((await cloud(d)).state === "connected" ? true : null),
    ms,
  );

/** Each device's local process started, as batolin start leaves it. */
export function localsUp(all: Devices, ds: Device[]): Promise<void> {
  return all.step("each device's local process started, by a command", async () => {
    // As after batolin start: hub start does not start box's.
    for (const d of ds) await d.ok(["line", "ls"]);
  });
}

/**
 * `box` made the hub, on 127.0.0.1:`port` only, and connected to it; with `lan`, on that address of
 * a network made up (one-lan.ts) too.
 */
export function hubUp(all: Devices, box: Device, port: number, lan?: string): Promise<void> {
  return all.step(`hub start on box, on ${lan ?? "127.0.0.1 only"}`, async () => {
    await box.ok(
      // --allow-idle-sleep: the tests' hub does not hold this computer awake.
      [
        "hub",
        "start",
        "--listen",
        `${lan ?? "127.0.0.1"}:${port}`,
        "--same-user",
        "--allow-idle-sleep",
      ],
      {
        answers: [
          { when: /The administrator's account name: $/, type: "joseph" },
          {
            when: /(New batolin passphrase for this computer|Passphrase for this device's confirm key): $/,
            type: PASS,
          },
          {
            when: /(New batolin passphrase for this computer|Passphrase for this device's confirm key), again: $/,
            type: PASS,
          },
        ],
      },
    );
    const { listen } = await box.json<{ listen: string[] }>(["hub", "status"]);
    const wanted = ["127.0.0.1", ...(lan === undefined ? [] : [lan])].map((a) => `${a}:${port}`);
    if (listen.join() !== wanted.join()) {
      await box.cli(["hub", "stop"]);
      assert.fail(`the hub listened on ${listen.join(", ")}: stopped`);
    }
    // hub start returns before this device is connected to it; approving needs that.
    await connected(all, box);
  });
}

/** The two codes a joining device shows, each at the end of a line: by their form, not the words. */
export const USER_CODE = /[ :]([0-9A-Z]{4}-[0-9A-Z]{4})\n/;
export const CHECK_CODE = /[ :]([0-9A-Z]{5}-[0-9A-Z]{5})\n/;

/** The check code a computer shows last, once it has joined with a pairing code: in bold there. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: what the terminal is told to do
const OWN_CODE = /Its check code: (?:\x1b\[1m)?([0-9A-Z]{5}-[0-9A-Z]{5})(?:\x1b\[22m)?\n/;
export const ownCheckCode = (stdout: string): string => OWN_CODE.exec(stdout)?.[1] ?? "none";

/** The join of `d` approved on `on`, the check code compared with the one `d` shows. */
const approved = (on: Device, name: string, userCode: string, shown: string) =>
  on.ok(["device", "approve", userCode], {
    answers: [
      {
        // Up to 0.2.4 the question has the name in it; since then it is on the page above. Of a new
        // device it asks whose it is from 0.6.1 on.
        when: /(?:Is "(.+)" at hand|the name it (?:gives itself|goes by):\n((?: {2}│ .+\n)+)[^◇]*(?:Is that device at hand|Does that computer)),?(?: and does it)? show (?:the check code )?(\S+?)(?:\?| too, and (whose) is it\?)[^◇]*$/,
        type: (m) => {
          // A long one is on several lines, each begun with a bar; in quotes.
          const said = m[1] ?? (m[2] ?? "").replaceAll(/ {2}│ |\n/g, "").slice(1, -1);
          assert.deepEqual([said, m[3]], [name, shown], `as ${name} shows it`);
          return m[4] === undefined ? "y" : "m";
        },
      },
      { when: PASSPHRASE, type: PASS },
    ],
  });

const onceShown = (on: Device, name: string) => (text: string) => {
  const [user, check] = [USER_CODE.exec(text)?.[1], CHECK_CODE.exec(text)?.[1]];
  return user === undefined || check === undefined ? null : approved(on, name, user, check);
};

/**
 * `d`, in the network already and marked to join again, brought to the hub at `address` by hand,
 * approved on `on`.
 */
export function rejoined(all: Devices, on: Device, d: Device, address: string): Promise<void> {
  return all.step(`${d.name} rejoins at ${address}, ${on.name} approves`, async () => {
    // As the hub has it: a hub's own computer is in it by the computer's name.
    const name = (JSON.parse(readFileSync(join(d.home, "cloud.json"), "utf8")) as CloudFile)
      .device_name;
    await d.ok(["device", "join", "--lan", address, "--rejoin"], {
      answers: [{ when: /Your batolin passphrase on this computer: $/, type: PASS }],
      onOutput: onceShown(on, name),
    });
    await connected(all, d);
  });
}

/**
 * `laptop` joined to the hub at `port` (of `lan`), approved on `box`, the check codes compared.
 * `again`: marked before to join again (device rejoin), it keeps its name and its passphrase.
 */
export function joined(
  all: Devices,
  box: Device,
  laptop: Device,
  port: number,
  lan = "127.0.0.1",
  again = false,
): Promise<void> {
  const joins = again ? "joins again" : "joins";
  const as = again ? ["--rejoin"] : ["--name", laptop.name];
  const typed = (when: RegExp): Answer => ({ when, type: PASS });
  const answers: Answer[] = again
    ? [
        typed(
          /(Your batolin passphrase on this computer|Passphrase of this device's confirm key): $/,
        ),
      ]
    : [
        typed(
          /(New batolin passphrase for this computer|A passphrase for this device's confirm key \(.*\)): $/,
        ),
        typed(
          /(New batolin passphrase for this computer|A passphrase for this device's confirm key \(.*\)), again: $/,
        ),
        {
          when: /This device was approved into the account (\S+)\. Is it yours\?[^◇]*$/,
          type: (m) => {
            assert.equal(m[1], "lan:joseph");
            return "y";
          },
        },
      ];
  return all.step(`${laptop.name} ${joins}, box approves, the check codes the same`, async () => {
    const ran = await laptop.ok(["device", "join", ...as, "--lan", `${lan}:${port}`], {
      answers,
      onOutput: onceShown(box, laptop.name),
    });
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
    await box.ok(["line", "share", "team"], { answers: SHARED });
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
