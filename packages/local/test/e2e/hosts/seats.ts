// What the hosts' files have in common (hosts.test.ts): seats of a host on a device of a test, a
// person's seat `ops` that writes to them, and a played model told beforehand what to do about each
// message. Everything it asks for is written down in the test; to anything else it says "Done.".

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { type Device, devices, ENTRY } from "../devices.ts";
import type { Played, PlayedModel } from "../real-dsh.ts";
import { localsUp, seat } from "../steps.ts";

/** What the model does about a message, in turn, "Done." after that; one alone, each time. */
export type Plan = (Played | ((messages: string) => Played))[] | Played;

export interface Seat {
  name: string;
  mode: string;
  /** What is not as in the others: a key, a directory (one of `work`, or a path), a program. */
  key?: string;
  cwd?: string;
  argv0?: string;
}

/** The plans by the word their message has, and the answers by them. */
export interface Plans {
  by: Map<string, Plan>;
  answer: (messages: string, key: string) => Played | null;
}

/** `refusedKey`: the model's service does not take it. */
export function plans(refusedKey?: string): Plans {
  const by = new Map<string, Plan>();
  const answer = (messages: string, key: string): Played | null => {
    if (key === refusedKey) {
      return { status: 401, error: "authentication_error", says: "invalid x-api-key" };
    }
    // The last message it was given: those before it are in the conversation too.
    const at = (word: string) => messages.lastIndexOf(word);
    const last = [...by.keys()].sort((a, b) => at(b) - at(a))[0];
    if (last === undefined || at(last) < 0) return null;
    const plan = by.get(last) as Plan;
    const next = Array.isArray(plan) ? plan.shift() : plan;
    return (typeof next === "function" ? next(messages) : next) ?? null;
  };
  return { by, answer };
}

/** How a host's seats are made. */
export interface Kit {
  kind: string;
  /** Its program on the device's PATH, and what it needs in its person's home. */
  prepare: (box: Device) => Promise<void>;
  /** adapters.<kind> of config.json. */
  adapter: (box: Device) => object;
  /** `start` but for the directory and the mode; `key` is what the seat is given now. */
  start: (seat: Seat, key: string | undefined) => object;
  /** What a seat's directory needs before it is started there. */
  place?: (dir: string) => void;
  /** Looked at once all is there, before anything of it is started. */
  ready?: (box: Device) => Promise<void>;
}

export interface State {
  seat: string;
  state: string;
  attention: { reason: string; error: string | null } | null;
  host_note?: { note: string } | null;
}
export const idle = (s: State) => (s.state === "idle" && s.attention === null ? true : null);

/** A device with the seats, each in a directory of its own, and a person's seat `ops`. */
export async function seatsOf(
  t: TestContext,
  seats: Seat[],
  model: PlayedModel,
  { by }: Plans,
  kit: Kit,
) {
  const all = devices(t);
  const box = all.device("box");
  await kit.prepare(box);
  const work = (name: string) => join(box.userHome, "work", name);
  const cwd = (s: Seat) => (s.cwd?.startsWith("/") ? s.cwd : work(s.cwd ?? s.name));
  for (const dir of new Set(seats.filter((s) => !s.cwd?.startsWith("/")).map(cwd))) {
    mkdirSync(dir, { recursive: true });
    kit.place?.(dir);
  }
  const configure = (keys: Record<string, string> = {}) =>
    box.configure({
      adapters: { [kit.kind]: kit.adapter(box) },
      seats: seats.map((s) => ({
        ...{ line: "team", name: s.name, kind: kit.kind, run: "on_message" },
        start: { ...kit.start(s, keys[s.name] ?? s.key), cwd: cwd(s), permission_mode: s.mode },
      })),
    });
  configure();
  batolinOnPath(box);
  await kit.ready?.(box);
  await localsUp(all, [box]);
  const ops = await seat(box, "ops");
  /** What `ops` was sent: by whom, and what. */
  const got = async () =>
    (
      await box.json<{ message: { body: string; from: { kind: string; name?: string } } }[]>([
        ...["queue", "ops", "--line", "team"],
      ])
    ).map(({ message: m }) => `${m.from.kind} ${m.from.name ?? ""}: ${m.body.trim()}`);
  return {
    ...{ all, box, model, work, configure, got },
    /** What the model does about `word` from now on. */
    plan: (word: string, plan: Plan) => by.set(word, plan),
    /** `word` said to the seat, and what the model then does; how much it had heard before. */
    say: async (name: string, word: string, plan: Plan = []) => {
      const before = model.heard.length;
      by.set(word, plan);
      const { all: told } = await box.ok(["send", name, "-", "--line", "team"], {
        ...{ ...ops, input: `say ${word}` },
      });
      // One sender wakes a seat ten times an hour at most (4.10): the test, not the host, is at fault.
      assert.doesNotMatch(told, /sender_seat_hour/);
      return before;
    },
    /** The first request with it. One sent before that may go in with what was sent before it. */
    heard: (word: string, from = 0) =>
      all.wait(`${word} at the model`, async () => {
        return model.heard.slice(from).find((m) => m.includes(word)) ?? null;
      }),
    /** The seat as `batolin status` gives it, once `is` has what it waits for. */
    state: <T>(name: string, what: string, is: (s: State) => T | null) =>
      all.wait(`${name}: ${what}`, async () => {
        const s = (await box.json<State[]>(["status", "team"])).find((x) => x.seat === name);
        return s === undefined ? null : is(s);
      }),
    /** How often `ops` was answered so by the seat, once it was. */
    answered: (name: string, text: string) =>
      all.wait(`${name}'s answer`, async () => {
        const its = (await got()).filter((m) => m === `seat ${name}: ${text}`);
        return its.length > 0 ? its.length : null;
      }),
  };
}

/** `batolin` where a session's commands find it: the tests' entry, with what that needs. */
export function batolinOnPath(box: Device): void {
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const env = Object.entries(box.environment()).map(([k, v]) => `export ${k}=${quoted(v)}\n`);
  const command = [process.execPath, ENTRY].map(quoted).join(" ");
  const file = join(box.userHome, "bin", "batolin");
  writeFileSync(file, `#!/bin/sh\n${env.join("")}exec ${command} "$@"\n`, { mode: 0o700 });
}

/** The command, where that is the `batolin` it finds, and else not at all. */
export const batolinIn = (box: Device, command: string): string =>
  `[ "$(command -v batolin)" = '${join(box.userHome, "bin", "batolin")}' ] || exit 98; ${command}`;
