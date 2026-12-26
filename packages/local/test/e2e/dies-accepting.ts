// Loaded by the processes of a device that is taking a hub over (Device.also), on the network of
// one-lan.ts: the process that records a stage of it (handover.json, BL_E2E_DIES_AT) is killed the
// moment the record is in its place, as by a power cut. No other stage, and no other file.

import "./one-lan.ts";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";

const at = process.env["BL_E2E_DIES_AT"];
if (at !== "initialized" && at !== "committing" && at !== "committed")
  throw new Error("dies-accepting: not set up");
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (basename(String(to)) !== "handover.json") return;
  if ((JSON.parse(fs.readFileSync(to, "utf8")) as { stage?: string }).stage !== at) return;
  process.kill(process.pid, "SIGKILL");
};
syncBuiltinESMExports();
