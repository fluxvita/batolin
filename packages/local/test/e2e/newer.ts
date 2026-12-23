// Loaded by the processes of a device that stands for a later batolin's (Device.also): its hub
// storage has one step more than this one's (decision record 0040), so it says a later
// hub_schema. Not for the hub's own device: the step is no migration to run.

import { RELAY_MIGRATIONS } from "../../src/hub/storage.ts";

(RELAY_MIGRATIONS as string[]).push("a step of a later batolin: said, never run (it is no SQL)");
