// The tests of a line's names, messages and states once more, one registration gone by line as
// several are (hubs.ts `throughAlways`): with one it is not, so that nobody would be the first to
// go that way when there are two. Fails if any of them comes to something else than it does
// without.

import { through } from "./by-line.ts";

through.on = true;
await import("./cloud-names.test.ts");
await import("./claim-registers.test.ts");
await import("./messages-cloud.test.ts");
await import("./seat-unregister.test.ts");
await import("./messages-hooks.test.ts");
await import("./messages-relay.test.ts");
await import("./messages-shared.test.ts");
await import("./remote-seats-wiring.test.ts");
await import("./status-report-wiring.test.ts");
