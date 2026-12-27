import * as catalogue from "../../src/cli/words/devices.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "device list": ["commands/device-list-revoke.ts"],
    "device revoke": ["commands/device-list-revoke.ts"],
  },
};
