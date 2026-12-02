// Connects to the local process (starting it if needed) as the endpoint lookup of 4.14 finds
// it, says hello and prints the reply's caller, limits and version as JSON. The smallest real
// client: used by the tests and by cold-start.ts.
import { Client } from "../src/client.ts";

const client = await Client.connect({ client: { kind: "script" } });
process.stdout.write(
  `${JSON.stringify({ v: client.version, caller: client.caller, limits: client.limits })}\n`,
);
client.close();
